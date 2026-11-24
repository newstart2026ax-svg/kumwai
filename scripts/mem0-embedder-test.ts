/**
 * Kumwai — Mem0 embedder protocol test (Nov 24, 2026).
 *
 * Proves the OpenAI embedder works through the real mem0ai code path,
 * without needing the network: a local mock OpenAI-compatible
 * /embeddings endpoint stands in for OpenRouter, and the test runs
 *  1. a factory embed with the shipped MEM0_EMBEDDER_CONFIG (baseURL
 *     overridden to the mock), asserting the dims and the request shape
 *     (model, input, encoding_format), and
 *  2. a Memory.search() through the same mock — the Memory's own
 *     embedder path — asserting it completes and returns an empty
 *     result set on an empty store.
 *
 * Why a mock: the openai client (like mem0ai's Groq client) uses
 * node-fetch, which ignores the egress proxy, so a live OpenRouter
 * call fails in this VM with EPROTO — the same pre-existing, VM-only
 * limitation as the Groq LLM path. On the live server (direct
 * internet) node-fetch works, exactly as it does for Groq today.
 * OpenRouter serving the model was verified separately (a real
 * /embeddings call returned a 1536-dim vector). Together the two
 * prove the deployed path: correct protocol here, live model there.
 *
 * Run: npx tsx scripts/mem0-embedder-test.ts
 * Live calls: none. No keys needed (dummy keys; localhost only).
 */
import http from 'node:http';
import { MEM0_EMBEDDER_CONFIG } from '../src/mastra/memory/mem0-learning.js';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

async function main() {
  // Mock OpenAI-compatible /embeddings endpoint: records the request,
  // returns a fixed vector of the configured dims.
  let seen: { method?: string; url?: string; body?: Record<string, unknown> } | null = null;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      seen = { method: req.method, url: req.url, body: JSON.parse(body) as Record<string, unknown> };
      const vec = Array.from({ length: MEM0_EMBEDDER_CONFIG.dims }, (_, i) => (i % 100) / 100);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [{ object: 'embedding', embedding: vec, index: 0 }],
          model: MEM0_EMBEDDER_CONFIG.model,
          usage: { prompt_tokens: 3, total_tokens: 3 },
        }),
      );
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const baseURL = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;

  try {
    const { EmbedderFactory, Memory } = await import('mem0ai/oss');
    const cfg = {
      apiKey: 'test-key',
      baseURL,
      model: MEM0_EMBEDDER_CONFIG.model,
    };

    // 1. Factory embed through the mock.
    const embedder = EmbedderFactory.create(MEM0_EMBEDDER_CONFIG.provider, cfg);
    const vec = await embedder.embed('Kumwai embedder probe');
    check('Factory embed returns the configured dims', vec.length === MEM0_EMBEDDER_CONFIG.dims, `${vec.length} dims`);
    check(
      'Embed request carries the shipped model + float encoding',
      seen?.body?.model === MEM0_EMBEDDER_CONFIG.model && seen?.body?.encoding_format === 'float',
      `model=${String(seen?.body?.model)}, encoding_format=${String(seen?.body?.encoding_format)}`,
    );

    // 2. Memory.search through the mock (the Memory's own embedder path).
    const mem = new Memory({
      version: 'v1.1',
      llm: { provider: 'groq', config: { apiKey: 'test-key', model: 'qwen/qwen3.8-27b' } },
      embedder: { provider: MEM0_EMBEDDER_CONFIG.provider, config: cfg },
      vectorStore: {
        provider: 'memory',
        config: { collectionName: 'embedder-test', dimension: MEM0_EMBEDDER_CONFIG.dims },
      },
      historyStore: { provider: 'sqlite', config: { historyDbPath: '/tmp/kumwai-mem0-health/embedder-test.db' } },
    });
    const res = await mem.search('Kumwai embedder probe', { filters: { user_id: 'seth' }, topK: 1 });
    const results = (res as { results?: unknown[] }).results ?? [];
    check('Memory.search completes on an empty store', Array.isArray(results) && results.length === 0, `${results.length} results`);
  } finally {
    server.close();
  }

  console.log(failures === 0 ? '\nMem0 embedder test: all green.' : `\nMem0 embedder test: ${failures} failure(s).`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
  console.error('FAIL  mem0 embedder test crashed:', err);
  process.exit(1);
});
