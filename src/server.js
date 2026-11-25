/**
 * Kumwai — HTTP server (plain Node rebuild, Nov 24, 2026).
 *
 * Plain node:http. No framework, no bundler. The API MUST match the
 * chat page (kumwai-chat/index.html) exactly — the page is the source
 * of truth for the contract:
 *
 * - GET  /health
 *   The Live/Offline dot polls this every 30s; it needs 2 consecutive
 *   failures to show Offline, so any 2xx here is Live.
 * - POST /api/agents/kumwai/stream
 *   SSE streaming chat. Body: { messages, resourceId, threadId }.
 *   The page reads lines starting with "data:", parses the JSON, and
 *   renders events of type "text-delta" (payload.text) as the reply;
 *   "tool-call" flips the thinking bubble to "Working on it…";
 *   "error" fails the reply. A reply ending with a line
 *   `RUN: <workflowId>:<runId>` is stripped and polled. Only the last
 *   6 messages arrive, each trimmed to 1,200 chars.
 * - GET  /api/workflows/:id/runs/:runId?fields=result,steps
 *   Background-run polling, every 5s up to ~10 min. The page reads
 *   run.status ("success" | "failed" | "canceled" | "bailed" |
 *   "suspended" | anything else = still working) and
 *   run.result.blocks (short blocks, one bubble each) + run.result.detail.
 * - POST /api/workflows/:id/start-async
 *   Starts a background run; returns { runId } immediately.
 * - POST /api/workflows/:id/runs/:runId/resume
 *   Human permit decision for a suspended run: { decision: "approved" |
 *   "declined", note }. The waiting run continues; a chat suspension is
 *   recorded for the next turn.
 * - GET  /api/agents
 *   Agent list — includes the tools and the key instruction lines so
 *   verification can see them.
 * - GET  /api/learning-status
 *   The learning layer's loud health check (online/offline + reason).
 *   Extra endpoint for the smoke test; the chat page does not use it.
 *
 * CORS: the chat page is served from github.io, a different origin —
 * every response carries Access-Control-Allow-Origin: * and OPTIONS is
 * answered, or the page cannot reach the server at all.
 *
 * Listens on port 4111 (env PORT), same as the Mastra build.
 */
import http from 'node:http';
import { env, modelId } from './config.js';
import { CHAT_TOOLS, RESEARCH_TOOLS, KUMWAI_INSTRUCTIONS, runChatTurn } from './agent.js';
import { learningStatus } from './memory/recall.js';
import { cogneeStatus } from './memory/cognee.js';
import { createRunRecord, runPollShape, getRunRecord } from './workflows/runs.js';
import { startResearchRun, RESEARCH_WORKFLOW_ID } from './workflows/research.js';
import { startProspectingRun, PROSPECTING_WORKFLOW_ID } from './workflows/prospecting.js';
import { startLearnRun, LEARN_WORKFLOW_ID } from './workflows/learn-from-chats.js';
import { startOutsideActionRun, OUTSIDE_ACTION_WORKFLOW_ID } from './workflows/outside-action.js';
import { createPermitGate, recordResume, readResume } from './tools/permit.js';
import { newRunId } from './harness/progress.js';
import { PermitSuspended } from './tools/permit.js';

const MAX_BODY_BYTES = 1024 * 1024;

const WORKFLOWS = {
  [RESEARCH_WORKFLOW_ID]: startResearchRun,
  [PROSPECTING_WORKFLOW_ID]: startProspectingRun,
  [LEARN_WORKFLOW_ID]: startLearnRun,
  [OUTSIDE_ACTION_WORKFLOW_ID]: startOutsideActionRun,
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Body over the 1 MiB limit.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Body is not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function sseEvent(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

async function handleStream(req, res, agentId) {
  if (agentId !== 'kumwai') {
    sendJson(res, 404, { error: `No agent "${agentId}".` });
    return;
  }
  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    sendJson(res, 400, { error: err.message });
    return;
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (messages.length === 0) {
    sendJson(res, 400, { error: 'messages is required (at least one message).' });
    return;
  }
  const runId = newRunId('chat');
  createRunRecord(runId, 'kumwai-chat', { threadId: body.threadId ?? 'phone-chat', resourceId: body.resourceId ?? 'seth' });
  const permitGate = createPermitGate(runId, 'chat');
  const ctx = { runId, permitGate, fetchImpl: fetch };

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  // Keep the connection alive past slow model starts: an immediate
  // comment line proves the stream is flowing.
  res.write(': kumwai stream open\n\n');

  const emitText = text => {
    if (text) sseEvent(res, { type: 'text-delta', payload: { text } });
  };
  try {
    const { text, suspended } = await runChatTurn(messages, {
      ctx,
      onToken: emitText,
      onToolCall: call => sseEvent(res, { type: 'tool-call', payload: { toolName: call.name } }),
    });
    if (suspended) {
      // The turn hit the permit seam: nothing executed. Say so in
      // plain words at the end of the reply, so Seth sees it in chat.
      const line = `\n\nWaiting on a permit — ${suspended.request.action} → ${suspended.request.target}. Nothing ran until a human approves it.`;
      emitText(line);
    }
    if (!text && !suspended) {
      emitText('I could not produce a reply — try again.');
    }
    sseEvent(res, { type: 'done', payload: {} });
    res.end();
  } catch (err) {
    if (err instanceof PermitSuspended) {
      emitText(`\n\nWaiting on a permit — ${err.request.action} → ${err.request.target}. Nothing ran until a human approves it.`);
      sseEvent(res, { type: 'done', payload: {} });
      res.end();
      return;
    }
    sseEvent(res, { type: 'error', payload: { message: err instanceof Error ? err.message : String(err) } });
    res.end();
  }
}

export function createServer() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const path = url.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      });
      res.end();
      return;
    }

    try {
      if (req.method === 'GET' && path === '/health') {
        sendJson(res, 200, { status: 'ok', agent: 'kumwai', model: modelId, uptimeSeconds: Math.round(process.uptime()) });
        return;
      }

      if (req.method === 'GET' && path === '/api/agents') {
        sendJson(res, 200, {
          kumwai: {
            id: 'kumwai',
            name: 'Kumwai',
            model: modelId,
            maxOutputTokens: 1024,
            instructions: KUMWAI_INSTRUCTIONS,
            tools: CHAT_TOOLS.map(t => ({ name: t.name, description: t.description })),
            researchTools: RESEARCH_TOOLS.map(t => ({ name: t.name, description: t.description })),
          },
        });
        return;
      }

      if (req.method === 'GET' && path === '/api/learning-status') {
        const [status, cognee] = await Promise.all([learningStatus(), cogneeStatus()]);
        sendJson(res, 200, { ...status, cognee });
        return;
      }

      const streamMatch = path.match(/^\/api\/agents\/([^/]+)\/stream$/);
      if (req.method === 'POST' && streamMatch) {
        await handleStream(req, res, streamMatch[1]);
        return;
      }

      const startMatch = path.match(/^\/api\/workflows\/([^/]+)\/start-async$/);
      if (req.method === 'POST' && startMatch) {
        const starter = WORKFLOWS[startMatch[1]];
        if (!starter) {
          sendJson(res, 404, { error: `No workflow "${startMatch[1]}".` });
          return;
        }
        let body;
        try {
          body = await readBody(req);
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
        const input = body.inputData ?? body;
        const { runId } = await starter(input);
        sendJson(res, 200, { runId, workflowId: startMatch[1], status: 'started' });
        return;
      }

      const resumeMatch = path.match(/^\/api\/workflows\/([^/]+)\/runs\/([^/]+)\/resume$/);
      if (req.method === 'POST' && resumeMatch) {
        const runId = resumeMatch[2];
        let body;
        try {
          body = await readBody(req);
        } catch (err) {
          sendJson(res, 400, { error: err.message });
          return;
        }
        const decision = body.decision;
        if (decision !== 'approved' && decision !== 'declined') {
          sendJson(res, 400, { error: 'decision must be "approved" or "declined".' });
          return;
        }
        const rec = await recordResume(runId, decision, body.note ?? '');
        sendJson(res, 200, { runId, workflowId: resumeMatch[1], ...rec });
        return;
      }

      const runMatch = path.match(/^\/api\/workflows\/([^/]+)\/runs\/([^/]+)$/);
      if (req.method === 'GET' && runMatch) {
        const shape = await runPollShape(runMatch[2]);
        if (!shape) {
          sendJson(res, 404, { error: `No run "${runMatch[2]}".` });
          return;
        }
        // A suspended run reports its permit request so the page can say why.
        const rec = getRunRecord(runMatch[2]);
        if (shape.status === 'suspended' && rec?.permit) {
          shape.permit = rec.permit;
        }
        sendJson(res, 200, shape);
        return;
      }

      sendJson(res, 404, { error: 'Not found.' });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      } else {
        try { res.end(); } catch { /* already closed */ }
      }
    }
  });
  return server;
}
