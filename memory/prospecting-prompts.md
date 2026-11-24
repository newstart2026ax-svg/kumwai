# Prospecting prompts — one task at a time

<!-- Seth's rule, Nov 22, 2026: Kumwai works one task per message. Short, focused asks — Groq's free tier caps at 7,000 input tokens a minute, so a long multi-step run stalls. One task, wait for the answer, then the next. If a call fails on rate limits, wait a minute and retry the same prompt. -->

## How to work
- One task per message. Never stack two jobs in one prompt.
- Short answers. A list, a dossier, or a draft — not all three.
- Search the web first, check the answer against the ICP block (`tether-icp-pilot-terms.md`), verify every fact against its source before it goes in a dossier or a draft.
- Drafts are for Seth's approval. Never send anything on your own.
- Contract first: every task below states its done_when — the exact finish line. A task is done only when every done_when item is met by evidence, never because the answer says so.
- Verify URLs live with verify-url before citing them. A search snippet is a lead, not a fact.
- Retry cap: never retry the same failing action more than 3 times. Same result twice → stop and tell Seth.
- A failed check reports expected / saw / next — never just "red".

## The dossier check — write it before the build (Nov 24, 2026)
A complete dossier has: company; size (employees/revenue/customers); agent use (proof agents are in production); recent incidents (one line each); CISO name (+ LinkedIn when public); gate fit (which gate and why); why now. Every field needs a source that was checked LIVE with verify-url — a search snippet is a lead, not a fact. A dossier missing any field or any live source is a draft with named gaps, never a finished dossier. (Same check lives in code at src/mastra/harness/dossier.ts — the prompt and the code must not drift apart.)

## The prompts (Seth sends one at a time)
1. Prospect hunt — "Find 3 large hospital systems running AI agents in production. For each: name, proof of agents in production with a source link, and the CISO name if it's public. Short list only, no dossiers yet." Done when: 3 prospects, each with name + proof with a source link + CISO where public; all mid-size/large/enterprise, none already in BankGate or Blitzrig outreach.
2. Breach watch — "Find the newest healthcare data breach from the last 3 days. Give me the company, what happened, the numbers from the company's own statement, and the exact agent action Tether would have held. One breach only." Done when: company named, what happened in one line, numbers from the company's own statement, and the exact agent action Tether would have held — all four present, numbers verified against the source.
3. Dossier — "Build a dossier for [name]: size, agent use, recent incidents, CISO and LinkedIn, which gate fits, why now. Verify every fact against its source. Keep it under a page." Done when: the dossier check above passes — every field filled and backed by a source checked live. Anything short of that is a draft with named gaps.
4. Rank — "Rank these prospects by fit: [list]. Score each on regulated, agents live, recent incident, reachable CISO. Best first, one line each." Done when: every prospect scored on all four, ranked best first, one line each.
5. Competitive watch — "Search for companies selling AI agent guardrails or governance. List 3, what they charge if it's public, and one weakness each." Done when: 3 companies, each with a price (or "not public") and one weakness, each backed by a source.
6. Warm-intro map — "Search the web for which of these prospect CISOs post on LinkedIn about AI agents: [names]. One line each." Done when: one line per named CISO, each saying whether they post about AI agents, with a source.
7. First touch — "Draft a first-touch LinkedIn message for [CISO name] at [company]: short, plainspoken, my voice, one scoped workflow, DM call to action. Draft only, don't send." Done when: one short draft in Seth's voice, one scoped workflow, DM call to action — and nothing sent.
8. List upkeep — "Review the prospect list. Remove any that no longer qualify, add today's new finds, and flag any already in BankGate or Blitzrig outreach." Done when: every entry re-checked against the ICP block, non-qualifiers removed, new finds added, BankGate/Blitzrig overlaps flagged.
