# Kumwai

**An agentic AI assistant, NOT a chatbot. "Arise and live."**

A model that learns, retains, and acts from memory stored in blocks — and
challenges its user by default. Built locally, Nov 12, 2026, on Seth's
go-word. Everything stays on this system until Seth transfers it to his.

## Stack

| Piece | Choice | Why |
|---|---|---|
| Framework | [Mastra](https://github.com/mastra-ai/mastra) | TypeScript-first agents; memory first-class; human-in-the-loop approval (the Tether permit seam); deploys to Cloudflare |
| Memory / learning | [Mem0 OSS](https://github.com/mem0ai/mem0) (`mem0ai/oss`) | Extracts durable facts after conversations, recalls them semantically; local, FastEmbed embeddings, no cloud |
| Model | Qwen 3.8 27B via Groq API | Live since Nov 21, 2026. Llama 4 Scout is the intended model, but Groq does not serve it to this account; Qwen is the live substitute. 67 GB Scout weights can't run locally, no GPU here |
| Block memory | Files, Geas-style | `memory/` — curated `MEMORY.md`, daily logs, people/group pages, index. The source of truth. |

Vendor copies of the framework sources live in `vendor/` for reference
(`vendor/mastra`, `vendor/mem0`). The app itself is `src/`.

## Layout

```
src/mastra/
  config.ts            env config — secrets only from the environment
  index.ts             Mastra instance (agent + workflow + storage)
  agents/kumwai.ts     the Kumwai agent — soul as instructions, Qwen model,
                       Mastra Memory (working memory + semantic recall)
  memory/blocks.ts     block memory: search/read/record over memory/ files
  memory/mem0-learning.ts  Mem0 OSS adapter (lazy, env-gated, telemetry off)
  tools/memory-tools.ts    search/read/record/learn tools
  tools/permit.ts          request-tether-permit — requireApproval seam (DESIGN ONLY)
  tools/skills.ts          load-skill — discover/load Agent Skills at runtime
  tools/files.ts           workspace-file — read/write/list inside workspace/ (writes permit-gated)
  tools/shell.ts           run-shell — allowlisted programs only (permit-gated)
  tools/workspace.ts       workspace confinement: path resolution + containment
  tools/teach.ts           teach-agent — STUB, future capability
  skills/loader.ts         skill discovery: reads skills/<name>/SKILL.md
  workflows/outside-action.ts  draft → suspend for permit → perform (stub) → record
memory/                Kumwai's own memory store (seeded Nov 12, 2026)
skills/                Agent Skills (Anthropic document skills, adapted Nov 21,
                       2026): docx, pdf, pptx, xlsx — SKILL.md + vendored scripts
docs/                  design docs: soul, memory architecture, autonomy
scripts/               boot-check.ts (fast, no model calls), smoke-test.ts (deep)
```

## Run

```bash
npm install
cp .env.example .env   # then add GROQ_API_KEY (Seth supplies it)
npm run dev            # mastra dev — Studio at http://localhost:4111
npm run build          # mastra build
npx tsx scripts/boot-check.ts   # fast verification, no model calls
npx tsx scripts/smoke-test.ts  # deep check: embeddings, recall, workflow permit flow
```

## What's blocked

- **Live model calls need `GROQ_API_KEY`.** Seth supplies it through secure
  entry; the stored connector is `custom.groq`. Model is Qwen 3.8 27B
  (Groq does not serve Llama 4 Scout to this account). Free-tier caps:
  1000 output tokens/min (agent caps `maxOutputTokens` at 512) and 7000
  input tokens/min (skill results are trimmed to fit).
- **Mem0 learning (fact extraction) does NOT work in this VM** (Nov 21,
  2026): mem0ai's Groq client uses node-fetch, which bypasses the egress
  proxy and fails with EPROTO. Mem0 reports ONLINE (it constructs fine)
  but `add()` fails. Block memory is the source of truth and works. Until then the agent loads, the memory tools work, and model calls
  fail with a clear auth error. No key is invented, bought, or committed.
- **Together AI is an alternative route, not wired yet.** One provider is
  enough for the scaffold; the switch is a config change.

## The Tether bound

No permit, no execution. Every outside-world action goes through the
`outside-action-workflow` (draft → suspend for a permit → perform → record)
or the `request-tether-permit` tool, which suspends the agent run for human
approval. **This scaffold's approval is a human tap, not a live Tether
permit.** Live gate wiring is a later, separately authorized step — no Tether
code or keys anywhere in this build, and `~/workspace/tether-worker/` was
not touched, copied, or read for key material.

## Known gaps (recorded, not fixed here)

- **Mem0 only adds memories** (since April 2026) — it never updates or
  deletes them. Corrections go to the block files (the source of truth);
  Mem0 recall is always read alongside a block search so a stale memory
  cannot stand alone.
- **Mem0 cross-tenant leak** (disclosed Oct 2026). This build is single-user
  and local, on a post-disclosure checkout, but a security review is still
  owed before any multi-user use.
- **Teaching other agents is a stub.** Interface defined, transfer refused
  until Seth orders the future build.
- **Document skills can execute now — behind a permit.** `docx`, `pdf`,
  `pptx`, `xlsx` (Anthropic's skills, adapted Nov 21, 2026) load through
  the `load-skill` tool, and their scripts run through the `workspace-file`
  and `run-shell` tools (added Nov 21, 2026): files confined to
  `workspace/`, shell limited to a strict allowlist (python3/node scripts
  from `workspace/` or `skills/`, libreoffice, installs). Every file write
  and every shell command suspends for human approval — no permit, no
  execution. The approval is still a human tap, not a live Tether permit
  (see "The Tether bound" above). She must never claim a script ran or a
  file was produced before the tool reports it.
- **Mastra is young (2024) and its API is still evolving.** Pinned versions
  are in `package.json`; expect upstream churn.
- **Observational memory** (Mastra's background compression) is not enabled
  yet — it has hidden LLM costs. Working memory + semantic recall are on.

## Telemetry

Off everywhere it can be turned off: `MEM0_TELEMETRY=false` is enforced in
code (`config.ts`, `mem0-learning.ts`), `DO_NOT_TRACK=1` is set in
`.env.example`. Note: the `create-mastra` CLI itself phones PostHog and its
shutdown timed out during scaffolding — that was the CLI, not this project,
and it is recorded in the build log, not reproduced here.
