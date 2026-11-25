# Kumwai — plain Node rebuild (v2.0.0, Nov 24, 2026)

Kumwai is Seth's AI assistant. This is the full rebuild Seth approved
Nov 24, 2026: **Mastra out, Mem0 out, plain Node in.** Local only — no
deploy, no live gate wiring. The live Mastra Kumwai stays up on `main`
until Seth deploys this branch.

## Why

The Nov 24 research (see `kumwai-rebuild-research-2026-11-24.md` in the
parent workspace) found the breakages were not framework problems:

- Memory went **offline silently** (Mem0 init failed, no error surfaced).
- Routing was **instruction-level** and failed 2 of 3 live tests.
- Streams die at the ~100s tunnel cutoff and on mobile-data blips
  (infrastructure — no framework fixes that; background runs do).

The fixes are structural, and they live here:

- **Routing is structural.** The chat function literally has no web
  tools (`src/agent.js` — `CHAT_TOOLS` has no `web-search`,
  `fetch-page`, or `verify-url`). Only the research/prospecting
  runners have them (`RESEARCH_TOOLS`). A model cannot be talked out
  of a function wiring.
- **Memory fails loudly.** The curated record is the file-based
  `MEMORY.md` + daily logs (the model reads them directly). Semantic
  recall is a JSON file of OpenRouter `text-embedding-3-small`
  embeddings (1536 dims) + cosine similarity in JS — no native
  modules, no ONNX, no FastEmbed. `learningStatus()` reports
  online/offline **with the exact reason**, and a failed write throws.
- **Background runs survive the cutoff.** Research + prospecting run
  as plain functions, archive answers in short blocks (≤600 chars) to
  `workspace/runs/<runId>/result.md`, and the chat page polls them.
- **Research is dated and verified in code (Nov 25, 2026).** The
  research + prospecting prompts carry today's UTC date, so "most
  recent" has an anchor and stale answers stop passing as current.
  And verify-url is enforced in `runResearchCall`, not just suggested
  in the prompt: every URL cited in a returned answer must have been
  verified live — by the model, or by the code itself as a backstop —
  and a dead citation throws instead of closing the run "done".

## Cognee memory layer (Nov 25, 2026 — Seth's pick)

Mastra stays out. Cognee is the learning/memory layer, implemented
as an **optional external service**, not a co-resident one:

- `src/memory/cognee.js` — plain `fetch` adapter to Cognee's
  documented HTTP API (`POST /api/v1/remember`, `/recall`,
  `/forget`). It only runs when `COGNEE_URL` is set (a Cognee server
  running **elsewhere** — a separate host, a local dev machine, or
  Cognee Cloud). Unset by default.
- **1GB fit verdict: does NOT fit co-resident.** Cognee is
  Python-first (TS client is a thin client to a Python API server)
  and Cognee 1.0 runs on a single Postgres. Python + Postgres on the
  1GB Node box was flagged MARGINAL in the Nov 24 research. Neither
  Cognee nor Postgres is installed here or on the live server. See
  `memory/learning-set/cognee-1gb-fit.md`.
- When Cognee is not configured, `cogneeStatus()` reports offline
  **with the reason**, and the file record + JSON recall stays the
  primary memory. A Cognee failure never breaks file memory:
  `search-memory` returns block + JSON recall hits and reports the
  Cognee reason alongside. `/api/learning-status` reports both layers.
- **COGX import path** (the 1GB-safe way Cognee knowledge gets in):
  `scripts/cogx-import.js` reads a COGX archive (Cognee's open
  exchange format; source adapters ship for Zep/Graphiti, Mem0,
  Letta, LangMem) and lands its facts in
  `memory/learning-set/cogx-imported.md`. No live Cognee service
  needed. Business-only: blocked records are skipped, counted, and
  reported — never written.
- **Curated learning set** in `memory/learning-set/` — Tether
  product, ICP + pilot terms, prospecting playbook, public SHAETHON
  facts, and the Cognee fit note. No Geas memory export (the Nov 15
  HOLD stands), no private material. See its `README.md` for the
  manifest and the deliberate exclusions.

## What changed vs the Mastra build

| Before (Mastra) | After (plain Node) |
|---|---|
| Mastra agent + workflows + bundler | Plain functions + `node:http` server |
| Mem0 (Groq extraction + FastEmbed/ONNX) | File blocks + JSON recall (OpenRouter embeddings) |
| `requireApproval: true` (framework suspend) | `src/tools/permit.js` — durable suspension records on disk + resume endpoint |
| `mastra build` → `.mastra/output/index.mjs` | `node --env-file=.env src/index.js` — no build step |
| zod schemas | Plain objects (no validation library) |
| `better-sqlite3` / LibSQL | JSON file store (no native modules) |

## What stayed (kept, not rewritten)

- The soul + `MEMORY.md` block structure and wording (copied verbatim).
- The agent instructions (verbatim, including ROUTE FIRST + harness rules).
- The extract → grade → record learning pipeline (worker/grader in
  separate contexts, exact-match dedupe, keyword dedupe as last gate).
- The harness: contract + `done_when`, `PROGRESS.md` run state,
  per-run JSONL traces, 3-retry cap, expected-vs-saw feedback,
  dossier schema + check.
- The background-run design: `workspace/runs/<runId>/result.md`,
  short blocks, chat polling, `RUN: <workflowId>:<runId>`.
- The permit seam concept (human approval = the permit; live Tether
  gate check stays **stubbed**).
- The web tools' behaviour (DuckDuckGo Lite, fetch-page, verify-url).
- The chat model (`qwen/qwen3-32b`, maxOutputTokens 1024) and the
  embeddings choice (`text-embedding-3-small`).
- The HTTP API contract the chat page expects (see `src/server.js`).

## Layout

```
src/
  index.js            entry point: node --env-file=.env src/index.js
  server.js           node:http server — /health, /api/agents,
                      /api/agents/kumwai/stream (SSE), /api/workflows/...
  config.js           env only, no validation library
  model.js            OpenRouter chat (stream + non-stream) + embeddings
  agent.js            chat turn + research call; CHAT_TOOLS vs RESEARCH_TOOLS
  memory/
    blocks.js         MEMORY.md + daily logs (source of truth)
    recall.js         JSON vector store + loud learningStatus()
    cognee.js         Cognee HTTP adapter (optional external service;
                      offline-with-reason when COGNEE_URL is unset)
    learn-from-chats.js  extract → grade → record
  harness/            contract, progress, result, retry, trace, check, dossier
  tools/              web, files, shell, workspace, skills, permit,
                      memory-tools, background, teach (stub)
  workflows/          research, prospecting, learn-from-chats,
                      outside-action, runs (registry)
scripts/
  test.js             21 tests, no live model calls (npm test)
  cogx-import.js      COGX archive → curated learning facts
                      (business-only, blocked records counted, never written)
  live-smoke.py       live proof with the real key (surrogate, never printed)
memory/               SOUL.md, MEMORY.md, prospecting prompts, ICP terms
  learning-set/       curated business-only learning set (Nov 25):
                      Tether product, ICP + pilot terms, prospecting
                      playbook, public SHAETHON facts, Cognee 1GB fit note
skills/               docx, pdf, pptx, xlsx (vendored, unchanged)
workspace/            runs land here; PROGRESS.md is the run-state file
```

## Run it

```sh
cp .env.example .env   # fill in OPENROUTER_API_KEY
node --env-file=.env src/index.js   # listens on port 4111
```

No `npm install` needed — **zero dependencies**. No build step.

## API (must match kumwai-chat/index.html)

- `GET /health` — Live/Offline dot (2 consecutive failures = Offline).
- `POST /api/agents/kumwai/stream` — SSE chat; body
  `{ messages, resourceId, threadId }`; emits `text-delta`,
  `tool-call`, `error`, `done` events. A reply ending with
  `RUN: <workflowId>:<runId>` is polled by the page.
- `GET /api/workflows/:id/runs/:runId?fields=result,steps` — run
  polling; status `success` / `failed` / `suspended` / working;
  `result.blocks` render as chat bubbles.
- `POST /api/workflows/:id/start-async` — start a background run.
- `POST /api/workflows/:id/runs/:runId/resume` — human permit
  decision: `{ decision: "approved" | "declined", note }`.
- `GET /api/agents` — agent list with tools + instructions.
- `GET /api/learning-status` — loud learning-layer health check.

## Tests

```sh
npm test            # 21 tests, mocked model transport, temp dirs only
```

Live proof (real model, real key via the connector surrogate — the
key is never printed or stored):

```sh
python3 scripts/live-smoke.py
```

It starts the server on a scratch port, runs a real chat stream, a
real research run (healthcare breach question), a learning-status
check, and a memory write + recall round-trip, then shuts down.

## Deploy (Seth, on the Chromebook — one command at a time)

See DEPLOY.md for the exact steps, including the rollback
(`git checkout main` + restart). The live server is untouched until
then. **Back up the live `memory/`, `.env`, and `workspace/` first** —
the branch ships a snapshot of the memory files, and the deploy must
restore the live ones after checkout.
