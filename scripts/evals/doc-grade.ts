// scripts/evals/doc-grade.ts — the deterministic grade of one document against the doc block of its task.json
// (docs/design/evals-v2.md, appendix F). The pass verdict uses only the fact patterns and the word limit:
//
// - A fact is found when its pattern matches anywhere in the document. It is wrong when any of its wrong patterns
//   matches. Patterns are JavaScript regex sources, matched case-insensitively.
// - pass: every fact found, no wrong fact, and words <= max_words when the task sets max_words.
// - words: tokens that hold a letter or a digit, so Markdown markup does not count.
// - Sentences: the text outside fenced code, split at blank lines, at headings and list items, and after . ! or ?
//   followed by white space. long_sentences counts the sentences of more than LONG_SENTENCE_WORDS words.
// - slop_hits: the Unslop alerts of `vale` with the config in evals/vale/. Alerts of other styles that a user config
//   adds do not count. null when vale is missing or fails, and
//   vale_status says why. slop_hits never changes pass.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { DocMetricField, DocSpec, TrialMetrics } from "./ledger.ts";

export const LONG_SENTENCE_WORDS = 25;
export const VALE_CONFIG = fileURLToPath(new URL("../../evals/vale/.vale.ini", import.meta.url));

export type ValeStatus = "ok" | "missing" | "error";
export type DocMetrics = Required<Pick<TrialMetrics, DocMetricField>>;
export type DocGrade = DocMetrics & {
  /** The fact ids whose pattern did not match, and those whose wrong pattern did. */
  missing: string[];
  wrong: string[];
  vale_status: ValeStatus;
  pass: boolean;
};
export type GradeOptions = { vale?: string; valeConfig?: string };

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu;
const wordCount = (text: string): number => text.match(WORD)?.length ?? 0;

/** The sentences of a document, fenced code removed. */
export function sentences(doc: string): string[] {
  const prose = doc.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "\n");
  return prose
    .split(/\n\s*\n|\n(?=\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\|))/)
    .flatMap((block) => block.split(/(?<=[.!?])\s+/))
    .map((s) => s.trim())
    .filter((s) => wordCount(s) > 0);
}

/** The number of Unslop alerts vale reports for the document, or a status that says why there is none. */
export function valeHits(doc: string, options: GradeOptions = {}): { hits: number | null; status: ValeStatus } {
  const run = spawnSync(options.vale ?? "vale", [`--config=${options.valeConfig ?? VALE_CONFIG}`, "--output=JSON", "--ext=.md"], {
    input: doc, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 60_000,
  });
  if (run.error) return { hits: null, status: (run.error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "error" };
  if (run.status !== 0 && run.status !== 1) return { hits: null, status: "error" };
  try {
    const files = JSON.parse(run.stdout || "{}") as Record<string, unknown>;
    const alerts = Object.values(files);
    if (!alerts.every(Array.isArray)) return { hits: null, status: "error" };
    const unslop = (alert: unknown): boolean => String((alert as { Check?: unknown }).Check ?? "").startsWith("Unslop.");
    return { hits: alerts.reduce((n: number, a) => n + (a as unknown[]).filter(unslop).length, 0), status: "ok" };
  } catch {
    return { hits: null, status: "error" };
  }
}

/** Grade one document against the doc block of its task. */
export function gradeDoc(doc: string, spec: DocSpec, options: GradeOptions = {}): DocGrade {
  const has = (source: string): boolean => new RegExp(source, "i").test(doc);
  const missing = spec.facts.filter((f) => !has(f.pattern)).map((f) => f.id);
  const wrong = spec.facts.filter((f) => (f.wrong ?? []).some(has)).map((f) => f.id);
  const words = wordCount(doc);
  const lengths = sentences(doc).map(wordCount);
  const factsFound = spec.facts.length - missing.length;
  const slop = valeHits(doc, options);
  return {
    facts_found: factsFound,
    facts_total: spec.facts.length,
    wrong_facts: wrong.length,
    words,
    words_per_fact: factsFound ? words / factsFound : null,
    mean_sentence_words: lengths.length ? lengths.reduce((s, n) => s + n, 0) / lengths.length : null,
    long_sentences: lengths.filter((n) => n > LONG_SENTENCE_WORDS).length,
    slop_hits: slop.hits,
    missing,
    wrong,
    vale_status: slop.status,
    pass: missing.length === 0 && wrong.length === 0 && (spec.max_words === undefined || words <= spec.max_words),
  };
}

/** The doc metrics of a grade, in the shape of the metrics of a ledger trial. */
export function docMetrics(grade: DocGrade): DocMetrics {
  const { facts_found, facts_total, wrong_facts, words, words_per_fact, mean_sentence_words, long_sentences, slop_hits } = grade;
  return { facts_found, facts_total, wrong_facts, words, words_per_fact, mean_sentence_words, long_sentences, slop_hits };
}
