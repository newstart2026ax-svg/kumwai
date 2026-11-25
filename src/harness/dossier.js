/**
 * Kumwai — harness: the prospect dossier check, written before the build.
 *
 * Loop layer (Nov 24, 2026): "write the check before the code." Before
 * Kumwai builds a prospect dossier, this file defines what a complete
 * dossier IS — the fields, and what counts as verified. A dossier is
 * complete only when checkDossier passes; anything short of that is a
 * draft with named gaps, never a finished dossier.
 *
 * The verified rule: a claim counts only when its source was checked
 * live (verify-url returned live) — a search snippet is a lead, not a
 * fact, and an unchecked URL is not a source. Every substantive field
 * needs a verified source naming that field.
 */
import { failCheck, passCheck } from './check.js';

/**
 * Deterministic dossier check. No model judgement: a field is either
 * filled and backed by a verified source, or it is missing. A source
 * with verified=false is unverified, never quietly accepted.
 *
 * Dossier shape:
 *   { company, size, agentUse, recentIncidents: [string],
 *     ciso: { name, linkedin? }, gateFit, whyNow,
 *     sources: [{ claim, url, verified }] }
 */
export function checkDossier(dossier) {
  const missing = [];
  const unverified = [];

  const verifiedFor = claim =>
    dossier.sources.some(s => s.claim === claim && s.verified === true);
  const claimedButUnverified = claim =>
    dossier.sources.some(s => s.claim === claim && s.verified === false) &&
    !verifiedFor(claim);

  if (!dossier.company?.trim()) missing.push('company');
  if (!dossier.size?.trim()) missing.push('size');
  else if (!verifiedFor('size')) missing.push('size (no verified source)');
  if (!dossier.agentUse?.trim()) missing.push('agentUse');
  else if (!verifiedFor('agentUse')) missing.push('agentUse (no verified source)');
  if (!dossier.recentIncidents || dossier.recentIncidents.length === 0) missing.push('recentIncidents');
  else if (!verifiedFor('incident')) missing.push('recentIncidents (no verified source)');
  if (!dossier.ciso?.name?.trim()) missing.push('ciso.name');
  else if (!verifiedFor('ciso')) missing.push('ciso.name (no verified source)');
  if (!dossier.gateFit?.trim()) missing.push('gateFit');
  else if (!verifiedFor('gateFit')) missing.push('gateFit (no verified source)');
  if (!dossier.whyNow?.trim()) missing.push('whyNow');
  else if (!verifiedFor('whyNow')) missing.push('whyNow (no verified source)');
  if (!dossier.sources || dossier.sources.length === 0) missing.push('sources');

  for (const claim of ['size', 'agentUse', 'incident', 'ciso', 'gateFit', 'whyNow']) {
    if (claimedButUnverified(claim)) unverified.push(claim);
  }

  const complete = missing.length === 0 && unverified.length === 0;
  const result = complete
    ? passCheck(
        'dossier-complete',
        'Every field filled and backed by a source checked live.',
        `All fields present for ${dossier.company}; every claim verified live.`,
      )
    : failCheck(
        'dossier-complete',
        'Every field filled and backed by a source checked live.',
        `Missing: ${missing.length > 0 ? missing.join(', ') : 'none'}. Unverified: ${unverified.length > 0 ? unverified.join(', ') : 'none'}.`,
        'Fill the missing fields and check each source live with verify-url before calling this dossier complete.',
        missing.length > 0 ? `First gap: ${missing[0]}` : undefined,
      );
  return { complete, missing, unverified, result };
}

/**
 * The check in plain words — the same text lives in
 * memory/prospecting-prompts.md, so the prompt and the code can never
 * drift apart. A dossier is complete when: company, size, agent use,
 * recent incidents, CISO name, gate fit, and why-now are all filled,
 * and every one of them is backed by a source that was checked live.
 * Anything short of that is a draft with named gaps.
 */
export const DOSSIER_CHECK_TEXT = `A complete dossier has: company; size (employees/revenue/customers); agent use (proof agents are in production); recent incidents (one line each); CISO name (+ LinkedIn when public); gate fit (which gate and why); why now. Every field needs a source that was checked LIVE with verify-url — a search snippet is a lead, not a fact. A dossier missing any field or any live source is a draft with named gaps, never a finished dossier.`;
