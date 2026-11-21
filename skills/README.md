# Kumwai — skills

Agent Skills, adapted from Anthropic's [`anthropics/skills`](https://github.com/anthropics/skills)
(Apache License 2.0 — each skill carries its own `LICENSE.txt`).

A skill is an instruction pack: a `SKILL.md` the agent loads before doing
one kind of work, plus helper scripts for the execution steps. Kumwai
discovers and loads them at runtime through the `load-skill` tool
(`src/mastra/tools/skills.ts`, loader in `src/mastra/skills/loader.ts`).

| Skill | When to load it |
|---|---|
| `docx` | Word documents (.docx/.dotx): create, edit, read, comments, tracked changes |
| `pdf` | PDF files: read/extract, merge/split, create, fill forms, OCR |
| `pptx` | PowerPoint decks (.pptx/.potx): create, edit, read, templates, QA |
| `xlsx` | Spreadsheets (.xlsx/.xlsm/.csv): create, edit, formulas, recalc |

## Status — what works today, what does not

**Works:** the knowledge. Load a skill and Kumwai follows its formats,
gotchas, and QA checklists when planning and drafting document work.

**NOT YET SUPPORTED:** execution. Kumwai has no shell, no file-read/write
tool, and no code-execution tool yet, so nothing in a skill that runs a
script, installs a package, renders output, or writes a file can happen
today. The vendored `scripts/` are stored for that future step. A skill
must never be used to claim a script ran or a file was produced.

Adding a skill later: drop a folder with a `SKILL.md` (frontmatter `name`
+ `description`, same format) under `skills/` — the loader picks it up
with no code change.
