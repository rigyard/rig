// scripts/evals/judge.ts — the optional decision-model judges of a documentation trial (docs/design/evals-v2.md,
// appendix F). Their scores are descriptive columns. analyze.ts never reads them, so they never change a verdict.
//
// Both backends speak the decisions contract: POST JSON {model?, state, questions: {key: {type, instructions,
// criteria?}}}. A noul answer holds P(true) in answers.<key>.noul. A choice answer holds answers.<key>.probabilities.
//
// - Jev runs only when RIG_EVAL_JEV_MODEL, RIG_EVAL_JEV_BASE_URL and OPENROUTER_API_KEY are all set. The URL is the
//   base plus JEV_PATH, with bearer auth.
// - basal runs only when RIG_EVAL_BASAL_URL is set. The URL is the base plus BASAL_PATH, with no auth and no model.
//
// The host of each backend and the key come only from the environment. A failed call, a timeout, a body that is not JSON or a refusal gives
// null for its cells and never throws. The result keeps no error text, no endpoint and no key.

import type { DocSpec, JudgeScores } from "./ledger.ts";

export const JEV_PATH = "/decisions";
export const BASAL_PATH = "/v1/systemone";
export const TIMEOUT_MS = 60_000;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]*(\/[A-Za-z0-9][A-Za-z0-9._+-]*)*$/;

export type Backend = { url: string; model?: string; key?: string };
export type Backends = { jev: Backend | null; basal: Backend | null };
/** The judge scores of one document. A backend that is not enabled is null. */
export type DocJudges = { jev: JudgeScores | null; basal: JudgeScores | null };
type Question = { type: "noul" | "choice"; instructions: string; criteria?: Record<string, string> };
type Fetch = typeof fetch;
/** env is required, so a caller decides which environment enables the backends. A test passes its own. */
export type JudgeOptions = { env: Record<string, string | undefined>; fetch?: Fetch; timeoutMs?: number };

/** One noul question per unslop rule. The keys are the rule names in the rules map of the scores. */
export const RULE_QUESTIONS: Record<string, string> = {
  filler: "Does this text contain filler phrases that add no information, such as 'it is worth noting that' or 'in order to'?",
  hype: "Does this text contain hype words such as seamless, robust, powerful or cutting-edge?",
  hedging: "Does this text hedge its claims with words such as might, perhaps, arguably or potentially?",
  not_x_but_y: "Does this text frame a point as 'not X but Y' or 'not just X, it is Y'?",
  rule_of_three: "Does this text use lists of three adjectives or three parallel phrases for rhetorical effect?",
};

const trimSlash = (url: string): string => url.replace(/\/+$/, "");

/** The enabled backends. Reads only the env it is given, so a test never sees the key of the shell. */
export function backends(env: Record<string, string | undefined>): Backends {
  const { RIG_EVAL_JEV_MODEL: model, RIG_EVAL_JEV_BASE_URL: jevBase, OPENROUTER_API_KEY: key, RIG_EVAL_BASAL_URL: basalBase } = env;
  return {
    jev: model && jevBase && key ? { url: trimSlash(jevBase) + JEV_PATH, model, key } : null,
    basal: basalBase ? { url: trimSlash(basalBase) + BASAL_PATH } : null,
  };
}

type Answers = { model: string | null; answers: Record<string, unknown> } | null;

async function ask(backend: Backend, state: string, questions: Record<string, Question>, options: JudgeOptions): Promise<Answers> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (backend.key) headers.Authorization = `Bearer ${backend.key}`;
  try {
    const response = await (options.fetch ?? fetch)(backend.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...(backend.model ? { model: backend.model } : {}), state, questions }),
      signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { model?: unknown; answers?: unknown };
    if (typeof body !== "object" || body === null || typeof body.answers !== "object" || body.answers === null) return null;
    const model = typeof body.model === "string" && MODEL_ID.test(body.model) ? body.model : null;
    return { model, answers: body.answers as Record<string, unknown> };
  } catch {
    return null;
  }
}

const isProbability = (p: unknown): p is number => typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 1;

/** P(true) of a noul answer, or null for a missing key, a refusal or any other type. An answer without a type counts. */
function noul(answers: Answers, key: string): number | null {
  const a = answers?.answers[key] as { type?: unknown; noul?: unknown } | undefined;
  return a && (a.type === undefined || a.type === "noul") && isProbability(a.noul) ? a.noul : null;
}

/** P(option) of a choice answer, or null for a missing key, a refusal or any other type. An answer without a type counts. */
function choice(answers: Answers, key: string, option: string): number | null {
  const a = answers?.answers[key] as { type?: unknown; probabilities?: Record<string, unknown> } | undefined;
  const p = a && (a.type === undefined || a.type === "choice") ? a.probabilities?.[option] : undefined;
  return isProbability(p) ? p : null;
}

const factQuestion = (claim: string): string => `Does this document state the following fact: ${claim}`;
const PAIR_QUESTION = "Which document explains the change better to an engineer who must review it: clearer, shorter, and with no false or missing facts?";
const pairState = (a: string, b: string): string => `Document A:\n\n${a}\n\n---\n\nDocument B:\n\n${b}`;

/**
 * P(first beats second) from one backend: the choice question in both orders, the probabilities averaged, so the
 * position of a document does not move the score. null when either order has no answer.
 */
async function prefer(backend: Backend, first: string, second: string, options: JudgeOptions): Promise<{ p: number | null; model: string | null }> {
  const question = { pair: { type: "choice" as const, instructions: PAIR_QUESTION, criteria: { A: "Document A is better", B: "Document B is better" } } };
  const [ab, ba] = await Promise.all([ask(backend, pairState(first, second), question, options), ask(backend, pairState(second, first), question, options)]);
  const p1 = choice(ab, "pair", "A");
  const p2 = choice(ba, "pair", "B");
  return { p: p1 === null || p2 === null ? null : (p1 + p2) / 2, model: ab?.model ?? ba?.model ?? null };
}

async function scoreDoc(backend: Backend, doc: string, spec: DocSpec, rival: string | null, options: JudgeOptions): Promise<JudgeScores> {
  const questions: Record<string, Question> = {};
  for (const [rule, instructions] of Object.entries(RULE_QUESTIONS)) questions[`rule_${rule}`] = { type: "noul", instructions };
  const claimed = spec.facts.filter((f) => f.claim !== undefined);
  for (const fact of claimed) questions[`fact_${fact.id}`] = { type: "noul", instructions: factQuestion(fact.claim as string) };
  const [answers, pair] = await Promise.all([
    ask(backend, doc, questions, options),
    rival === null ? Promise.resolve({ p: null, model: null }) : prefer(backend, doc, rival, options),
  ]);
  return {
    model: answers?.model ?? pair.model,
    rules: Object.fromEntries(Object.keys(RULE_QUESTIONS).map((rule) => [rule, noul(answers, `rule_${rule}`)])),
    facts: Object.fromEntries(claimed.map((f) => [f.id, noul(answers, `fact_${f.id}`)])),
    pairwise: pair.p,
  };
}

/**
 * Judge one document with every enabled backend. `rival` is the document of the paired arm (rig for none, none for
 * rig) of the same task and trial number, or null when there is none; pairwise is then null.
 */
export async function judgeDoc(doc: string, spec: DocSpec, rival: string | null, options: JudgeOptions): Promise<DocJudges> {
  const enabled = backends(options.env);
  const run = (b: Backend | null): Promise<JudgeScores | null> => (b ? scoreDoc(b, doc, spec, rival, options) : Promise.resolve(null));
  const [jev, basal] = await Promise.all([run(enabled.jev), run(enabled.basal)]);
  return { jev, basal };
}

/** The judges field of a ledger trial: the enabled backends only, or undefined when none is enabled. */
export function ledgerJudges(judges: DocJudges): { jev?: JudgeScores; basal?: JudgeScores } | undefined {
  const out = { ...(judges.jev ? { jev: judges.jev } : {}), ...(judges.basal ? { basal: judges.basal } : {}) };
  return Object.keys(out).length ? out : undefined;
}
