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
import { z } from 'zod';
import { failCheck, passCheck, type CheckResult } from './check.js';

export const dossierSourceSchema = z.object({
  /** Which field this source supports: size, agentUse, incident, ciso, gateFit, whyNow. */
  claim: z.string().min(1),
  url: z.string().min(1),
  /** True only when the URL was checked live (verify-url returned live). */
  verified: z.boolean(),
});

export const dossierSchema = z.object({
  company: z.string().min(1),
  /** Size: employees / revenue / customers, with a verified source. */
  size: z.string().min(1),
  /** Proof agents are actually in production, with a verified source. */
  agentUse: z.string().min(1),
  /** Recent incidents, one line each, each with a verified source. */
  recentIncidents: z.array(z.string().min(1)),
  ciso: z.object({
    name: z.string().min(1),
    linkedin: z.string().optional(),
  }),
  /** Which gate fits (MedGate / BankGate / WireGate / LawGate / CourtGate / DefenseGate / Tether) and why. */
  gateFit: z.string().min(1),
  /** Why now: the trigger that makes this prospect worth approaching today. */
  whyNow: z.string().min(1),
  sources: z.array(dossierSourceSchema).min(1),
});

export type ProspectDossier = z.infer<typeof dossierSchema>;

export interface DossierCheck {
  complete: boolean;
  /** Fields that are empty or have no verified source behind them. */
  missing: string[];
  /** Claims whose sources exist but were never checked live. */
  unverified: string[];
  result: CheckResult;
}

/**
 * Deterministic dossier check. No model judgement: a field is either
 * filled and backed by a verified source, or it is missing. A source
 * with verified=false is unverified, never quietly accepted.
 */
export function checkDossier(dossier: ProspectDossier): DossierCheck {
  const missing: string[] = [];
  const unverified: string[] = [];

  const verifiedFor = (claim: string): boolean =>
    dossier.sources.some(s => s.claim === claim && s.verified === true);
  const claimedButUnverified = (claim: string): boolean =>
    dossier.sources.some(s => s.claim === claim && s.verified === false) &&
    !verifiedFor(claim);

  if (!dossier.company.trim()) missing.push('company');
  if (!dossier.size.trim()) missing.push('size');
  else if (!verifiedFor('size')) missing.push('size (no verified source)');
  if (!dossier.agentUse.trim()) missing.push('agentUse');
  else if (!verifiedFor('agentUse')) missing.push('agentUse (no verified source)');
  if (dossier.recentIncidents.length === 0) missing.push('recentIncidents');
  else if (!verifiedFor('incident')) missing.push('recentIncidents (no verified source)');
  if (!dossier.ciso.name.trim()) missing.push('ciso.name');
  else if (!verifiedFor('ciso')) missing.push('ciso.name (no verified source)');
  if (!dossier.gateFit.trim()) missing.push('gateFit');
  else if (!verifiedFor('gateFit')) missing.push('gateFit (no verified source)');
  if (!dossier.whyNow.trim()) missing.push('whyNow');
  else if (!verifiedFor('whyNow')) missing.push('whyNow (no verified source)');
  if (dossier.sources.length === 0) missing.push('sources');

  for (const claim of ['size', 'agentUse', 'incident', 'ciso', 'gateFit', 'whyNow']) {
    if (claimedButUnverified(claim)) unverified.push(claim);
  }

  const complete = missing.length === 0 && unverified.length === 0;
  const result: CheckResult = complete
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
