#!/usr/bin/env node
/**
 * Kumwai — COGX import (plain Node rebuild, Nov 25, 2026).
 *
 * The 1GB-safe way Cognee knowledge gets into Kumwai WITHOUT a live
 * Cognee service on the 1GB box. Cognee's COGX format is the open
 * exchange format for memory: a versioned JSONL archive of typed
 * records. Cognee ships source adapters for Zep/Graphiti, Mem0,
 * Letta and LangMem, so a Zep/Graphiti export (or a Cognee export)
 * can be read here and landed as curated files Kumwai already knows
 * how to read (searchBlocks reads every .md under memory/).
 *
 * Usage:
 *   node scripts/cogx-import.js <cogx.jsonl> [--dry-run] [--out <path>]
 *   node scripts/cogx-import.js --help
 *
 * - Input is one JSON record per line (JSONL), or a JSON array file.
 *   Record types (per docs.cognee.ai, COGX): Document, Episode,
 *   Entity, Fact, Memory, Memory block, Raw node. A Graphiti-style
 *   dump ({ nodes: [...], edges: [...] }) is also accepted.
 * - Output defaults to memory/learning-set/cogx-imported.md, inside
 *   this rebuild only. It never touches ~/workspace/kumwai (live) or
 *   Geas's ~/MEMORY.md / ~/memory/ — this script reads ONE file you
 *   hand it, nothing else.
 * - BUSINESS-ONLY, LOUDLY. Records matching the blocklist below
 *   (health, family-private, trust/estate, addresses, keys, safe
 *   words) are SKIPPED, counted, and listed by index + matched
 *   pattern — their content is never written. Duplicates and empty
 *   records are skipped and counted too. Nothing is dropped silently.
 * - --dry-run prints the counts and writes nothing.
 *
 * Exit codes: 0 = import landed (or dry-run clean), 1 = bad input /
 * unreadable file / write failure. A blocked record is NOT an error
 * exit — it is a counted skip, reported in the output header.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = path.join(PROJECT_ROOT, 'memory', 'learning-set', 'cogx-imported.md');

/**
 * Blocklist — business-only curated set. Any record whose text
 * matches one of these is skipped, counted, and never written.
 * These are the categories Seth named Nov 25, 2026: private health,
 * family personal details, the farewell letter held in trust, Linda
 * executor/contingency details, home address/phone, safe words,
 * keys/credentials. Matching is on the record text, case-insensitive.
 */
export const BLOCKLIST = [
  /cancer/i,
  /chemo/i,
  /stroke/i,
  /\bmaddie\b/i,
  /\bmadison\b/i,
  /farewell/i,
  /executor/i,
  /contingency/i,
  /safe word/i,
  /api[_ ]?key/i,
  /password/i,
  /private key/i,
  /602-441/i,
  /1117 w corona/i,
  /1117 w\. corona/i,
];

function normalize(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function blockedBy(text) {
  for (const re of BLOCKLIST) {
    if (re.test(text)) return re.source;
  }
  return null;
}

function recordType(rec) {
  const raw = rec.type ?? rec.record_type ?? rec.kind ?? '';
  return String(raw).toLowerCase().replace(/[^a-z]+/g, ' ');
}

/** Convert one COGX record to a single curated fact line, or null when it carries nothing usable. */
export function recordToFact(rec) {
  const type = recordType(rec);
  if (type.includes('fact')) {
    const s = rec.subject ?? rec.from ?? '';
    const p = rec.predicate ?? rec.relation ?? '';
    const o = rec.object ?? rec.to ?? '';
    if (!s || !o) return null;
    let line = `${s} ${p} ${o}`.replace(/\s+/g, ' ').trim();
    if (rec.valid_at) line += ` (valid from ${rec.valid_at})`;
    if (rec.invalid_at) line += ` (superseded ${rec.invalid_at})`;
    return line;
  }
  if (type.includes('memory block')) {
    const name = rec.name ?? rec.title ?? 'Memory block';
    const body = rec.content ?? rec.text ?? '';
    return body ? `${name}: ${body}` : null;
  }
  if (type.includes('memory')) {
    return rec.text ?? rec.content ?? rec.memory ?? null;
  }
  if (type.includes('entity')) {
    const name = rec.name ?? '';
    if (!name) return null;
    const desc = rec.description ?? rec.text ?? '';
    return desc ? `${name} — ${desc}` : name;
  }
  if (type.includes('episode')) {
    const turns = Array.isArray(rec.turns) ? rec.turns : Array.isArray(rec.messages) ? rec.messages : [];
    if (turns.length === 0) return rec.text ?? rec.content ?? null;
    const joined = turns.map(t => `${t.role ?? 'speaker'}: ${t.content ?? t.text ?? ''}`).join(' / ');
    return joined.slice(0, 280);
  }
  if (type.includes('document')) {
    const title = rec.title ?? rec.name ?? 'Document';
    const body = rec.content ?? rec.text ?? '';
    return body ? `${title}: ${body.slice(0, 280)}` : title;
  }
  if (type.includes('raw node')) {
    return JSON.stringify(rec).slice(0, 280);
  }
  // Unknown type: keep the text if it has one, so nothing usable is lost — the header records the type.
  if (typeof rec.text === 'string' && rec.text.trim()) return rec.text.trim().slice(0, 280);
  if (typeof rec.content === 'string' && rec.content.trim()) return rec.content.trim().slice(0, 280);
  return null;
}

/** Expand a parsed input file into a flat record list (JSONL, JSON array, or Graphiti nodes/edges dump). */
export function parseCogxInput(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    const arr = JSON.parse(trimmed);
    if (!Array.isArray(arr)) throw new Error('COGX input is a JSON array wrapper but did not parse to an array.');
    return arr;
  }
  // Try a single JSON document first (a one-record file, or a
  // Graphiti nodes/edges dump). A multi-line JSONL file will fail
  // this parse — that is expected, not an error — and falls through
  // to line-by-line parsing below. (A JSONL file also starts with
  // '{', so this must be attempted, not assumed.)
  try {
    const obj = JSON.parse(trimmed);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      if (Array.isArray(obj.nodes) || Array.isArray(obj.edges)) {
        const nodes = (obj.nodes ?? []).map(n => ({ type: 'Entity', ...n }));
        const edges = (obj.edges ?? []).map(e => ({ type: 'Fact', subject: e.from ?? e.source, predicate: e.relation ?? e.type, object: e.to ?? e.target, valid_at: e.valid_at, invalid_at: e.invalid_at }));
        return [...nodes, ...edges];
      }
      return [obj];
    }
  } catch {
    // Not a single document — treat as JSONL.
  }
  const records = [];
  for (const [i, line] of trimmed.split('\n').entries()) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch (err) {
      throw new Error(`COGX line ${i + 1} is not valid JSON: ${err.message}`);
    }
  }
  return records;
}

/** Convert records to facts with loud accounting. Returns { facts, skipped } — skipped entries name index + reason, never content. */
export function convertCogxRecords(records) {
  const facts = [];
  const skipped = [];
  const seen = new Set();
  records.forEach((rec, i) => {
    const fact = recordToFact(rec);
    if (!fact || !fact.trim()) {
      skipped.push({ index: i, reason: 'empty — record carried no usable text' });
      return;
    }
    const blocked = blockedBy(fact);
    if (blocked) {
      skipped.push({ index: i, reason: `blocked — matches business-only blocklist (${blocked})` });
      return;
    }
    const norm = normalize(fact);
    if (seen.has(norm)) {
      skipped.push({ index: i, reason: 'duplicate — same fact already imported' });
      return;
    }
    seen.add(norm);
    facts.push({ index: i, type: recordType(rec) || 'record', text: fact.trim() });
  });
  return { facts, skipped };
}

function renderOutput({ source, facts, skipped }) {
  const now = new Date().toISOString();
  const lines = [
    '# COGX import — curated learning facts',
    '',
    '<!-- Imported by scripts/cogx-import.js from a COGX archive (Cognee exchange format).',
    `Source: ${source}. Imported: ${now}.`,
    `Counts: ${facts.length} facts landed, ${skipped.length} records skipped (blocked / duplicate / empty — listed below by index and reason, content never written).`,
    'Business-only: no health, family-private, trust/estate, address, key, or safe-word material. If a future import needs a blocked fact, Seth approves it by name first. -->',
    '',
    '## Facts',
    '',
  ];
  for (const f of facts) lines.push(`- ${f.text}`);
  if (facts.length === 0) lines.push('- (none — every record was skipped; see below)');
  lines.push('', '## Skipped records (index + reason, no content)', '');
  if (skipped.length === 0) lines.push('- (none)');
  for (const s of skipped.slice(0, 50)) lines.push(`- record ${s.index}: ${s.reason}`);
  if (skipped.length > 50) lines.push(`- ... and ${skipped.length - 50} more skipped records`);
  lines.push('');
  return lines.join('\n');
}

export async function runCogxImport(inputPath, { dryRun = false, outPath = DEFAULT_OUT, allowOutsideMemoryDir = false } = {}) {
  // Validate the destination FIRST, before reading or parsing anything,
  // so a bad destination fails fast with the right message.
  // The only exception is the test suite, which passes
  // allowOutsideMemoryDir: true to write into its temp dir.
  const out = path.resolve(outPath);
  const memoryDir = path.join(PROJECT_ROOT, 'memory');
  if (!allowOutsideMemoryDir && !out.startsWith(memoryDir)) {
    throw new Error(`Refusing to write outside the rebuild memory dir: ${out}`);
  }
  let raw;
  try {
    raw = await fs.readFile(inputPath, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read COGX input at ${inputPath}: ${err.message}`);
  }
  const records = parseCogxInput(raw);
  const { facts, skipped } = convertCogxRecords(records);
  if (!dryRun) {
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, renderOutput({ source: inputPath, facts, skipped }), 'utf8');
  }
  return { input: inputPath, records: records.length, imported: facts.length, skipped: skipped.length, skippedDetail: skipped, out: dryRun ? null : out, dryRun };
}

function printHelp() {
  console.log([
    'Usage: node scripts/cogx-import.js <cogx.jsonl> [--dry-run] [--out <path>]',
    '',
    'Imports a COGX archive (JSONL, one record per line, or a JSON array)',
    'into memory/learning-set/cogx-imported.md as curated facts.',
    'Business-only: health / family-private / trust / address / key /',
    'safe-word records are skipped, counted, and never written.',
    '--dry-run prints counts and writes nothing.',
  ].join('\n'));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h') || args.length === 0) {
    printHelp();
    process.exit(args.length === 0 ? 1 : 0);
  }
  const input = args.find(a => !a.startsWith('--'));
  const dryRun = args.includes('--dry-run');
  const outIdx = args.indexOf('--out');
  const outPath = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : DEFAULT_OUT;
  runCogxImport(input, { dryRun, outPath })
    .then(r => {
      console.log(`COGX import: ${r.records} records read, ${r.imported} facts landed, ${r.skipped} skipped.`);
      for (const s of r.skippedDetail.slice(0, 20)) console.log(`  skipped record ${s.index}: ${s.reason}`);
      if (r.out) console.log(`Wrote ${r.out}`);
      if (dryRun) console.log('(dry run — nothing written)');
    })
    .catch(err => {
      console.error(`COGX import FAILED: ${err.message}`);
      process.exit(1);
    });
}
