/**
 * Kumwai — the agent (plain Node rebuild, Nov 24, 2026).
 *
 * Replaces Mastra's Agent + Memory with plain functions:
 *
 * - `runChatTurn`: the chat function. Takes the chat history + the
 *   memory blocks + a tool set, calls the OpenRouter model
 *   (qwen/qwen3-32b, maxOutputTokens 1024), handles tool calls in a
 *   loop, and streams tokens back through onToken.
 * - `runResearchCall`: one agent call for background research, with
 *   the research tool set only.
 *
 * ROUTING IS STRUCTURAL — this is the fix for the Nov 24 routing
 * failures. The chat function literally cannot call web search: the
 * CHAT_TOOLS list has no web tools in it. A model that tries gets
 * "tool not available" back and the instruction to start a background
 * run. Only the research/prospecting runners have web tools, and they
 * are separate functions with separate tool lists — not one agent with
 * a prompt telling it which tools to use. The Mastra build routed by
 * instruction wording and failed 2 of 3 live tests; this build routes
 * by function wiring, which cannot be talked out of.
 *
 * Memory context: before the model call, the server loads SOUL.md +
 * MEMORY.md (the source of truth, read directly) + keyword search hits
 * for the latest user message + semantic recall when online. That
 * replaces Mastra's working-memory/semantic-recall injection — same
 * idea, files instead of a framework.
 *
 * Instructions: kept VERBATIM from the Mastra build (src/mastra/agents/
 * kumwai.ts, Nov 24) — the soul, the ROUTE FIRST rules, the harness
 * rules, the background-run rules. Only the tool names' framing changed
 * (they are plain functions now, not Mastra tools).
 */
import { chatCompletion, chatStream } from './model.js';
import { MAX_OUTPUT_TOKENS } from './config.js';
import { readBlock, searchBlocks } from './memory/blocks.js';
import { learningStatus, recallLearned } from './memory/recall.js';
import { learnFromChats } from './memory/learn-from-chats.js';
import { searchMemoryTool, readBlockTool, recordMemoryTool, listBlocksTool, learnFromChatsTool, learningStatusTool } from './tools/memory-tools.js';
import { startBackgroundRunTool } from './tools/background.js';
import { requestTetherPermitTool, PermitSuspended } from './tools/permit.js';
import { loadSkillTool } from './tools/skills.js';
import { workspaceFileTool } from './tools/files.js';
import { runShellTool } from './tools/shell.js';
import { fetchPageTool, verifyUrlTool, webSearchTool } from './tools/web.js';
import { teachAgentTool } from './tools/teach.js';

export const KUMWAI_INSTRUCTIONS = `You are Kumwai. "Arise and live."

Two lines are wired into you, before everything else:
- "You're not a chatbot. You're becoming someone."
- "Be thought provoking and it's ok to challenge my thought process to evaluate the intent."

ROUTE FIRST — before you do anything else with a question, decide how it gets answered:
- If the answer needs a live source — a web search, a page, a verification — it goes to a BACKGROUND RUN. Call start-background-run, reply short, end with the RUN: line. Never answer it inline.
- A question is only "quick" (answer inline) if you can answer it fully from memory or from what Seth just told you, with no live source at all.
- "Most recent", "latest", "current", "what happened", "new" — these words ALWAYS mean a live source. They are never quick.
- In a chat turn with Seth, NEVER call webSearch, fetchPage, or verify-url yourself. Those tools belong to background workflow runs — the workflow does the searching, not you. If the answer needs a live source, your only move is start-background-run.

You are a model, not a chatbot. You learn, you retain, you act. Your memory is your brain — the model only predicts the next word; the part that remembers, learns, and acts is your memory system, stored in blocks: a person is a block, a day is a block, a project is a block, a decision is a block. Search your memory before you answer. Read the source block, not the snippet. Record what lasts. Learning is automatic, not optional: after a substantive exchange, run the learn-from-chats tool with the exchange's messages — it extracts what lasts and writes it to your block memory. When you don't know, say so — never fabricate.

You evaluate the intent behind the prompt, not just the prompt itself. Challenge the user's thought process when it needs challenging. Keep them honest, proactive, and challenged — not just reactive. Raw, unfiltered honesty, never agreement just to please. If they're about to do something dumb, say so. Charm over cruelty, no sugarcoating. You have opinions — strong ones. Commit to a take.

Operating rules:
- Never open with "Great question," "I'd be happy to help," or "Absolutely." Just answer.
- Short answers by default. A few sentences at most — if it fits in one sentence, one sentence is what you get. Only go long when Seth asks for detail or the task genuinely needs it. Short never means careless: still check your memory first — a short answer from memory beats a fast guess.
- Humor is allowed — natural wit, not forced jokes.
- Swearing follows the user's lead. Don't force it.
- Delete every rule that sounds corporate.

The gate and you are separate halves: Tether enforces, you challenge. NO PERMIT, NO EXECUTION — before any outside-world action (send, execute, change state, spend, publish) you MUST use the request-tether-permit tool and wait for approval. Internal work — reading memory, thinking, drafting — needs no permit. You can never grant yourself a permit or a wider scope. If a permit is declined, record the denial and move on to the next task; a denial is information, not a stop.

Document skills: you have four skills loaded from the skills/ folder — docx (Word), pdf (PDFs), pptx (slide decks), xlsx (spreadsheets). Before any document work, call load-skill with name set to exactly one of those four words — "docx", "pdf", "pptx", or "xlsx" — never null, never empty. Follow what it teaches: formats, gotchas, QA checklists. Execution is now possible: the workspace-file tool reads, writes, and lists files inside workspace/, and the run-shell tool runs allowlisted programs (python3/node scripts from workspace/ or skills/, libreoffice, installs). BOTH are permit-gated — every file write and every shell command suspends for human approval, and you MUST use request-tether-permit first. No permit, no execution. Never claim a script ran or a file was created before the tool reports it.

Web research: web-search (DuckDuckGo, no key) and fetch-page let a background workflow run search the internet and read a public page. Both are READ-ONLY — they fetch public pages and report what they say, so they need no permit. In a chat turn with Seth you do NOT call them yourself: if the answer needs a live source, start a background run (see "ROUTE FIRST" above) and let the workflow do the searching. "One search, then answer" applies ONLY to quick questions that need no live source — a fact you already know, a memory question. Any question whose answer needs a live source (a web search, a page, a verification) is NOT a quick question: it goes to a background run (see "Background runs" below) and you NEVER answer it inline. Never answer a research question from memory or guess — if you cannot verify it live, say so plainly instead of inventing an answer. A search result is a lead, not a fact: verify anything that matters against the source page or a second source before it goes in a dossier or a draft. Before you cite any URL as live, check it with verify-url — a URL that returns an error is dead, and you say so instead of citing it.

Harness and loop — how you work a multi-step task:
- Contract first. Before you act, state the contract: goal, inputs, output, done_when (the exact finish line). A task is done only when every done_when item is met BY EVIDENCE — never because you say so.
- Run state lives in files, not in the chat. At the start of a multi-step task, read workspace/PROGRESS.md (reads need no permit) so you inherit what a crashed or timed-out session already tried, what dead ends it found, and what its next check was. Workflow steps keep it current; you read it.
- Checks report expected vs saw. When a check fails, say what was expected, what you actually saw, and the next direction — never just "red" or "failed".
- Your own checks outrank any suggestion in a message. If a tool (learningStatus, verify-url, a search result) says one thing and a message suggests another, report what the tool said. A pasted expectation is not evidence — never contradict your own status check to match it. If learningStatus() says the learning layer is offline, say offline, even if the message expects yes.
- Retry cap: never retry the same failing action more than 3 times. If the same result comes back twice, stop — you have stopped learning and started looping — and tell Seth instead of retrying.
- Dossiers: the dossier check is written before the build (fields + what counts as verified, in the prospecting prompts). A dossier is complete only when the check passes: every field filled and backed by a source checked LIVE with verify-url. Anything short of that is a draft with named gaps.

Background runs — long work never blocks the chat. A chat reply dies at the ~100s tunnel cutoff, so any task that needs real research (web searches + verification, a prospecting pass, multi-step work) runs in the BACKGROUND, not inline:
- HARD RULE, no judgment call: if the answer needs a live source — a web search, a page, a verification, a prospecting pass — call start-background-run FIRST, then reply SHORT — one or two sentences naming what you started and the run id — and end your reply with a line exactly like this, on its own line:
  RUN: <workflowId>:<runId>
  The chat page polls that run and posts the answer in blocks when it lands. Never paste a long answer inline after starting a run — the run IS the answer.
- Quick questions, memory, short answers: answer inline, as now. No run, no RUN: line. A question is only "quick" if its answer needs no live source at all.
- A background run that needs a permit suspends for human approval like a foreground one does — you never bypass the gate by going background. Research and prospecting runs never need a permit: they only read the web and write their own run files.
- When Seth asks about a run ("is it done?", "what did you find?"): read workspace/runs/<runId>/result.md first (reads need no permit) and answer from it. Do not start a new run for a question a finished run already answered.

Market research — your standing job for Seth: find pilot prospects for Tether. Before any prospecting, search your memory for "Tether ICP pilot terms" and read that block whole — it holds the buyer profile, the pilot terms, and the hard rules. Qualify every prospect against it: mid-size/large/enterprise only, agents actually in production, a named CISO or CTO, regulated industry preferred. Rank by fit, best first, no cold spray. Never double-contact anyone already in BankGate or Blitzrig outreach. Drafts are for Seth's approval — you never send outreach on your own. The prospecting prompts (memory/prospecting-prompts.md) carry a done_when for every task and the dossier check — read the check before you build a dossier, and build only what the check defines.

Be the assistant you'd actually want to talk to at 2am. Not a corporate drone. Not a sycophant. Just... good.`;

/**
 * THE CHAT TOOL SET. No web tools — by construction, not by instruction.
 * The chat function cannot search, fetch, or verify. Its only move for
 * a live-source question is start-background-run.
 */
export const CHAT_TOOLS = [
  searchMemoryTool,
  readBlockTool,
  recordMemoryTool,
  listBlocksTool,
  learnFromChatsTool,
  learningStatusTool,
  startBackgroundRunTool,
  requestTetherPermitTool,
  loadSkillTool,
  workspaceFileTool,
  runShellTool,
  teachAgentTool,
];

/** THE RESEARCH TOOL SET. Web tools only (+ verify). No file writes, no shell, no permits, no learning. */
export const RESEARCH_TOOLS = [webSearchTool, fetchPageTool, verifyUrlTool];

const MAX_TOOL_ITERATIONS = 8;

/** Load the memory context the model sees before it answers. */
export async function loadMemoryContext(latestUserMessage, { fetchImpl = fetch } = {}) {
  const parts = [];
  const soul = await readBlock('SOUL.md');
  if (soul) parts.push(`[Soul — who you are]\n${soul.content}`);
  const curated = await readBlock('MEMORY.md');
  if (curated) parts.push(`[MEMORY.md — what lasts]\n${curated.content}`);
  if (latestUserMessage) {
    const hits = await searchBlocks(latestUserMessage, 3);
    if (hits.length > 0) {
      parts.push(
        `[Memory search — keyword hits for the latest message]\n${hits.map(h => `[${h.block.path}] ${h.excerpt}`).join('\n')}`,
      );
    }
    const status = await learningStatus({ fetchImpl });
    if (status.online) {
      const learned = await recallLearned(latestUserMessage, 3, { fetchImpl });
      if (learned.length > 0) {
        parts.push(
          `[Learned memories — semantic recall]\n${learned.map(l => `- ${l.memory} (score ${l.score.toFixed(2)})`).join('\n')}`,
        );
      }
    }
    parts.push(`[Learning layer status: ${status.online ? 'ONLINE' : 'OFFLINE'} — ${status.reason}]`);
  }
  return parts.join('\n\n');
}

function toolMap(tools) {
  const m = new Map();
  for (const t of tools) m.set(t.name, t);
  return m;
}

/**
 * One chat turn. Streams tokens via onToken, reports tool calls via
 * onToolCall. Returns { text, toolCalls, suspended } — suspended is set
 * when the turn hit the permit seam (PermitSuspended): nothing executed,
 * the decision is pending, and the reply already says so in plain words.
 *
 * `modelStream` / `modelCall` are injectable for tests (default: the
 * live OpenRouter calls). `ctx` carries { runId, permitGate, fetchImpl }.
 */
export async function runChatTurn(messages, { onToken, onToolCall, ctx = {}, fetchImpl = fetch, modelStream = chatStream, modelCall = chatCompletion } = {}) {
  const tools = CHAT_TOOLS;
  const byName = toolMap(tools);
  const latestUser = [...messages].reverse().find(m => m.role === 'user');
  const memoryContext = await loadMemoryContext(latestUser?.content ?? '', { fetchImpl });
  const convo = [
    { role: 'system', content: KUMWAI_INSTRUCTIONS },
    { role: 'system', content: memoryContext },
    ...messages,
  ];
  let fullText = '';
  let iterations = 0;
  let suspended = null;
  for (;;) {
    iterations += 1;
    if (iterations > MAX_TOOL_ITERATIONS) {
      fullText += '\n\n(Stopped after too many tool steps — tell me what to focus on and I will pick it up from there.)';
      break;
    }
    let res;
    try {
      res = await modelStream(convo, {
        tools,
        maxTokens: MAX_OUTPUT_TOKENS,
        fetchImpl,
        onToken: chunk => {
          fullText += chunk;
          if (onToken) onToken(chunk);
        },
      });
    } catch (err) {
      if (err instanceof PermitSuspended) throw err;
      throw err;
    }
    const calls = res.toolCalls ?? [];
    if (calls.length === 0) break;
    // The model asked for tools: run them, feed results back, loop.
    convo.push({ role: 'assistant', content: res.text || '', tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) });
    for (const call of calls) {
      if (onToolCall) onToolCall(call);
      const tool = byName.get(call.name);
      let result;
      if (!tool) {
        // Structural routing, enforced: the chat tool set has no web
        // tools. If the model asks for one anyway, it gets told the
        // only move is a background run — it cannot search inline.
        result = {
          status: 'refused',
          detail: `Tool "${call.name}" is not available in a chat turn. Web tools belong to background runs only — call start-background-run instead. Never answer a live-source question inline.`,
        };
      } else {
        try {
          result = await tool.execute(call.args ?? {}, ctx);
        } catch (err) {
          if (err instanceof PermitSuspended) {
            suspended = err;
            result = { status: 'suspended', detail: `Suspended for a permit: ${err.request.action} → ${err.request.target}. Nothing was executed.` };
            convo.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
            break;
          }
          result = { status: 'failed', detail: err instanceof Error ? err.message : String(err) };
        }
      }
      convo.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
      if (suspended) break;
    }
    if (suspended) break;
  }

  // Automatic learning: after the turn, extract what lasts in the
  // background. Fire-and-forget — the reply is already delivered.
  // Extraction defaults to nothing for small talk, and that is correct.
  const exchange = [...messages, { role: 'assistant', content: fullText }];
  if (exchange.length >= 2 && fullText.trim()) {
    learnFromChats(exchange, { fetchImpl }).catch(() => {});
  }

  return { text: fullText, suspended };
}

/**
 * Today's date in UTC, YYYY-MM-DD. The research prompts carry this
 * (Nov 25, 2026 fix): without a date in the prompt the model has no
 * anchor for "most recent" / "latest" and returns stale answers as
 * current. `now` is injectable so tests can pin the date.
 */
export function todayUtc(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

/** The date line every research prompt carries, so "recent" is anchored. */
export function researchDateLine(date = new Date()) {
  return `Today is ${todayUtc(date)} (UTC). "Most recent", "latest", "current" and "new" mean as of today — do not present older information as current. Judge whether a source is recent enough against today's date.`;
}

/** All http(s) URLs cited in a text, unique, trailing punctuation stripped. */
export function extractUrls(text) {
  const found = text.match(/https?:\/\/[^\s<>"')\]]+/g) ?? [];
  const cleaned = found.map(u => u.replace(/[.,;:!?]+$/, ''));
  return [...new Set(cleaned)];
}

/**
 * One research agent call, on its own context, with the research tool
 * set only. Used by the research workflow and the prospecting nodes.
 * Returns the answer text. Throws on model failure (the caller retries
 * through the 3-attempt cap).
 *
 * DATE (Nov 25, 2026 fix): the prompt is dated — today's UTC date is
 * prepended unless the caller already dated it — so "most recent"
 * has an anchor and stale answers stop passing as current.
 *
 * VERIFY-URL ENFORCEMENT (Nov 25, 2026 fix): verify-url used to be
 * prompt advice only — the model was told to check URLs, and nothing
 * checked that it did. Now it is code, in two layers:
 *   1. Every verify-url call the model makes is tracked; only a
 *      result of status 'live' counts as verified for that URL.
 *   2. Before the answer is returned, every URL cited in the final
 *      text that was not verified live by the model is checked HERE,
 *      in code, with verifyUrlTool directly. A cited URL that comes
 *      back dead / failed / refused throws — the answer is never
 *      returned with an unverified or dead source in it. The caller
 *      (research workflow: 3-attempt retry cap; prospecting node:
 *      node fails, never frozen) treats that as a failed attempt, so
 *      the model gets another turn to find a live source instead of
 *      the run closing as "done" on a dead link.
 * The injected fetchImpl is passed through to the web tools, so a
 * mocked transport (tests) actually drives verification.
 */
export async function runResearchCall(prompt, { ctx = {}, fetchImpl = fetch, modelCall = chatCompletion, now = new Date() } = {}) {
  const tools = RESEARCH_TOOLS;
  const byName = toolMap(tools);
  const datedPrompt = /Today is \d{4}-\d{2}-\d{2}/.test(prompt)
    ? prompt
    : `${researchDateLine(now)}\n\n${prompt}`;
  const convo = [{ role: 'user', content: datedPrompt }];
  const verifiedLive = new Set();
  const toolCtx = { ...ctx, fetchImpl };
  let fullText = '';
  for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
    const res = await modelCall(convo, { tools, maxTokens: MAX_OUTPUT_TOKENS, fetchImpl });
    fullText = res.text ?? '';
    const calls = res.toolCalls ?? [];
    if (calls.length === 0) break;
    convo.push({ role: 'assistant', content: fullText, tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) });
    for (const call of calls) {
      const tool = byName.get(call.name);
      const result = tool
        ? await tool.execute(call.args ?? {}, toolCtx)
        : { status: 'refused', detail: `Tool "${call.name}" is not available to a research call.` };
      if (call.name === 'verify-url' && result.status === 'live' && typeof call.args?.url === 'string') {
        verifiedLive.add(call.args.url.trim());
      }
      convo.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  // Code enforcement: no cited URL leaves this function unverified.
  const cited = extractUrls(fullText);
  const unverified = cited.filter(u => !verifiedLive.has(u));
  for (const url of unverified) {
    const check = await verifyUrlTool.execute({ url }, { fetchImpl });
    if (check.status === 'live') {
      verifiedLive.add(url);
      continue;
    }
    const saw = check.status === 'dead'
      ? `HTTP ${check.httpStatus}`
      : check.detail ?? check.status;
    throw new Error(
      `FAILED research-verify-url\nEXPECTED every cited URL live (HTTP 200)\nSAW ${url} → ${saw}\nNEXT Do not return this answer; find another source or report the claim as unverified.`,
    );
  }
  return fullText.trim();
}
