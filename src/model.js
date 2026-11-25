/**
 * Kumwai — model calls (plain Node rebuild, Nov 24, 2026).
 *
 * One file, two calls, both against OpenRouter with the global fetch
 * (undici — honours the egress proxy, so it works in the VM and on the
 * server). No SDK, no bundler, no native modules.
 *
 * - chatCompletion: one non-streaming chat call, with optional OpenAI-style
 *   tool definitions. Returns the assistant message (text + tool calls).
 * - chatStream: the same call with stream:true; invokes onToken for each
 *   text delta and onToolCall when the model asks for a tool.
 * - embed: one embedding call to openai/text-embedding-3-small (1536 dims,
 *   ~$0.02/1M tokens). No local ONNX, no FastEmbed — that trap is gone.
 *
 * Every function takes an optional `fetchImpl` so tests can inject a
 * mock transport instead of a live model. The VM's egress proxy closes
 * pooled connections, so every request sends `Connection: close`.
 */
import { env, MAX_OUTPUT_TOKENS } from './config.js';

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const CHAT_TIMEOUT_MS = 120_000;
const EMBED_TIMEOUT_MS = 30_000;

function postHeaders() {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
    'X-Title': 'Kumwai',
    Connection: 'close',
  };
}

function withTimeout(ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, done: () => clearTimeout(timer) };
}

/** Shape of a tool the model may call: { name, description, parameters } (JSON Schema). */
export function toOpenAiTools(tools) {
  return tools.map(t => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/** One non-streaming chat call. Returns { text, toolCalls: [{id, name, args}], usage }. */
export async function chatCompletion(messages, { tools = [], maxTokens = MAX_OUTPUT_TOKENS, temperature, fetchImpl = fetch } = {}) {
  if (!env.OPENROUTER_API_KEY) {
    throw new Error('No OPENROUTER_API_KEY — live model calls need the key. Set it in .env.');
  }
  const body = {
    model: env.OPENROUTER_MODEL,
    messages,
    max_tokens: maxTokens,
  };
  if (temperature !== undefined) body.temperature = temperature;
  if (tools.length > 0) body.tools = toOpenAiTools(tools);
  const t = withTimeout(CHAT_TIMEOUT_MS);
  let res;
  try {
    res = await fetchImpl(`${OPENROUTER_BASE}/chat/completions`, {
      method: 'POST',
      headers: postHeaders(),
      body: JSON.stringify(body),
      signal: t.signal,
    });
  } finally {
    t.done();
  }
  if (!res.ok) {
    throw new Error(`OpenRouter returned ${res.status}`);
  }
  const data = await res.json();
  const choice = data.choices?.[0];
  const msg = choice?.message ?? {};
  const toolCalls = (msg.tool_calls ?? []).map(tc => ({
    id: tc.id,
    name: tc.function?.name ?? '',
    args: parseToolArgs(tc.function?.arguments),
  }));
  return { text: msg.content ?? '', toolCalls, usage: data.usage ?? null };
}

function parseToolArgs(raw) {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { _raw: raw };
  }
}

/**
 * Streaming chat call. onToken(text) fires per text delta; onToolCall
 * fires once per tool call (with the full arguments). Resolves with the
 * full text + tool calls when the stream ends. `onEvent` receives every
 * raw SSE event object (used by the server to forward reasoning deltas
 * so the connection stays alive).
 */
export async function chatStream(messages, { tools = [], maxTokens = MAX_OUTPUT_TOKENS, onToken, onToolCall, onEvent, fetchImpl = fetch } = {}) {
  if (!env.OPENROUTER_API_KEY) {
    throw new Error('No OPENROUTER_API_KEY — live model calls need the key. Set it in .env.');
  }
  const body = {
    model: env.OPENROUTER_MODEL,
    messages,
    max_tokens: maxTokens,
    stream: true,
  };
  if (tools.length > 0) body.tools = toOpenAiTools(tools);
  const t = withTimeout(CHAT_TIMEOUT_MS);
  let res;
  try {
    res = await fetchImpl(`${OPENROUTER_BASE}/chat/completions`, {
      method: 'POST',
      headers: postHeaders(),
      body: JSON.stringify(body),
      signal: t.signal,
    });
  } catch (err) {
    t.done();
    throw err;
  }
  if (!res.ok) {
    t.done();
    throw new Error(`OpenRouter returned ${res.status}`);
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    t.done();
    throw new Error('OpenRouter did not return a stream body.');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let fullText = '';
  const toolCalls = new Map(); // index -> { id, name, argsText }
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n');
      buf = parts.pop();
      for (const line of parts) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const json = trimmed.slice(5).trim();
        if (!json || json === '[DONE]') continue;
        let evt;
        try {
          evt = JSON.parse(json);
        } catch {
          continue;
        }
        if (onEvent) onEvent(evt);
        const delta = evt.choices?.[0]?.delta ?? {};
        if (typeof delta.content === 'string' && delta.content) {
          fullText += delta.content;
          if (onToken) onToken(delta.content);
        }
        for (const tc of delta.tool_calls ?? []) {
          const idx = tc.index ?? 0;
          const cur = toolCalls.get(idx) ?? { id: tc.id ?? '', name: '', argsText: '' };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name = tc.function.name;
          if (typeof tc.function?.arguments === 'string') cur.argsText += tc.function.arguments;
          toolCalls.set(idx, cur);
        }
      }
    }
    if (buf.trim().startsWith('data:')) {
      const json = buf.trim().slice(5).trim();
      if (json && json !== '[DONE]') {
        try {
          const evt = JSON.parse(json);
          const delta = evt.choices?.[0]?.delta ?? {};
          if (typeof delta.content === 'string' && delta.content) {
            fullText += delta.content;
            if (onToken) onToken(delta.content);
          }
        } catch { /* trailing fragment, ignore */ }
      }
    }
  } finally {
    t.done();
    try { reader.cancel(); } catch { /* already closed */ }
  }
  const calls = [...toolCalls.values()]
    .filter(c => c.name)
    .map(c => ({ id: c.id, name: c.name, args: parseToolArgs(c.argsText) }));
  for (const c of calls) if (onToolCall) onToolCall(c);
  return { text: fullText, toolCalls: calls };
}

/** One embedding. Returns a 1536-dim number array. Throws on failure — never a silent zero vector. */
export async function embed(text, { fetchImpl = fetch } = {}) {
  if (!env.OPENROUTER_API_KEY) {
    throw new Error('No OPENROUTER_API_KEY — embeddings need the key. Set it in .env.');
  }
  const t = withTimeout(EMBED_TIMEOUT_MS);
  let res;
  try {
    res = await fetchImpl(`${OPENROUTER_BASE}/embeddings`, {
      method: 'POST',
      headers: postHeaders(),
      body: JSON.stringify({ model: env.OPENROUTER_EMBED_MODEL, input: text }),
      signal: t.signal,
    });
  } finally {
    t.done();
  }
  if (!res.ok) {
    throw new Error(`OpenRouter embeddings returned ${res.status}`);
  }
  const data = await res.json();
  const vec = data.data?.[0]?.embedding;
  if (!Array.isArray(vec) || vec.length !== 1536) {
    throw new Error(`Embedder returned ${Array.isArray(vec) ? vec.length : 'no'} dims, expected 1536.`);
  }
  return vec;
}
