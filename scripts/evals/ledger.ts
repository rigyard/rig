// scripts/evals/ledger.ts — the schema, the parser and the guards of evals/ledger.jsonl and evals/tasks/<fx>/task.json.
// docs/design/evals.md is the spec. The parser checks the shape of each line and the links between lines. Gate
// judgments (G1 to G4) live in analyze.ts, because a ledger line that the parser rejects can never be repaired.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scanPrivacy } from "./privacy.ts";

export const LEDGER_FILE = "evals/ledger.jsonl";

export const METRIC_FIELDS = [
  "cost_usd", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "wall_s", "turns", "files_changed", "lines_added",
  "lines_removed", "complexity_delta", "comment_density", "one_caller_defs", "out_of_scope_files", "test_edits", "debug_lines", "network_denied",
] as const;
export type MetricField = (typeof METRIC_FIELDS)[number];
/** Metrics that later trials carry and earlier ledger lines lack. A line parses with or without them. */
export const OPTIONAL_METRIC_FIELDS = ["upstream_attempts"] as const;
export type OptionalMetricField = (typeof OPTIONAL_METRIC_FIELDS)[number];
/** The metrics of doc-grade.ts. A trial carries all of them, or none when its task type is not documentation. */
export const DOC_METRIC_FIELDS = [
  "facts_found", "facts_total", "wrong_facts", "words", "words_per_fact", "mean_sentence_words", "long_sentences", "slop_hits",
] as const;
export type DocMetricField = (typeof DOC_METRIC_FIELDS)[number];
/** null means the harness or the metric code could not measure the value. */
export type TrialMetrics = Record<MetricField, number | null> & Partial<Record<OptionalMetricField | DocMetricField, number | null>>;

export const INVALID_REASONS = ["model-mismatch", "grader-read", "sibling-read", "infra-error", "instruction-leak"] as const;
export type InvalidReason = (typeof INVALID_REASONS)[number];
export const FAILURE_CLASSES = ["wrong-behavior", "broke-callers", "edited-tests", "timeout", "other"] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];
export const TASK_TYPES = ["bug-fix", "implementation", "test-writing", "refactor", "review", "documentation", "planning"] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export type ModelSpec = { harness: string; model: string; effort: string };

export type Prereg = {
  schema: 2;
  kind: "prereg";
  run: string;
  date: string;
  unit: string;
  arms: string[];
  tasks: string[];
  models: ModelSpec[];
  trials_per_task: number;
  margin_pp: number;
  primary: "rig-none";
  seed: number;
};

type TrialBase = {
  schema: 2;
  kind: "trial";
  run: string;
  date: string;
  unit: string;
  arm: string;
  task: string;
  task_sha256: string;
  grader_sha256: string;
  harness: string;
  harness_version: string;
  model: string;
  effort: string;
  trial: number;
  /** The number of an earlier trial of the same cell that this trial reruns: an infra-error, or a timeout that this trial reruns with a longer cap. */
  replaces?: number;
  /** The wall-clock cap of the trial in seconds. A line without it ran under the 600 s cap of the first runs. */
  max_time_s?: number;
  metrics: TrialMetrics;
  diff_sha256: string;
  /** Descriptive judge scores of a documentation trial. analyze.ts never reads them. */
  judges?: TrialJudges;
};
/** The cap of the first runs, which lines without max_time_s ran under. */
export const DEFAULT_MAX_TIME_S = 600;
export type PassTrial = TrialBase & { outcome: "pass" };
export type FailTrial = TrialBase & { outcome: "fail"; failure_class: FailureClass };
export type InvalidTrial = TrialBase & { outcome: "invalid"; invalid_reason: InvalidReason };
export type Trial = PassTrial | FailTrial | InvalidTrial;

export type Calibration = {
  schema: 2;
  kind: "calibration";
  task: string;
  model: string;
  harness: string;
  effort: string;
  k: number;
  n: number;
  /** screen: fewer than 3 trials, which never exclude a task. */
  status: "ok" | "ceiling" | "floor" | "screen";
};

export type Audit = {
  schema: 2;
  kind: "audit";
  run: string;
  task: string;
  arm: string;
  trial: number;
  reviewer: string;
  verdict: "correct" | "incorrect" | "unknown";
};

export type GraderCheck = {
  schema: 2;
  kind: "grader-check";
  task: string;
  grader_sha256: string;
  good_pass: number;
  good_total: number;
  bad_fail: number;
  bad_total: number;
};

/**
 * What one decision-model backend said about one document. Each probability is in [0, 1] and null when the call failed
 * or the model refused. model is the model name the backend echoed, null when it echoed none.
 */
export type JudgeScores = {
  model: string | null;
  /** P(true) per unslop rule question, keyed by rule name. */
  rules: Record<string, number | null>;
  /** P(the document states the fact) per fact id of the task. */
  facts: Record<string, number | null>;
  /** P(this document beats the paired rig or none document of the same task and trial), both orders averaged. */
  pairwise: number | null;
};
/** A backend that was not enabled for the trial is absent. */
export type TrialJudges = { jev?: JudgeScores; basal?: JudgeScores };

export type LedgerLine = Prereg | Trial | Calibration | Audit | GraderCheck;

/** One fact a document must state. pattern and wrong are JavaScript regex sources, matched case-insensitively. */
export type DocFact = {
  id: string;
  pattern: string;
  /** Patterns of false statements about the fact. Any match makes the document state a wrong fact. */
  wrong?: string[];
  /** The fact in words, for the optional judges. A judge asks no question for a fact without a claim. */
  claim?: string;
};
export type DocSpec = { facts: DocFact[]; max_words?: number };

export type Task = {
  id: string;
  type: TaskType;
  source: { benchmark: string; instance: string; license: string };
  prompt_file: string;
  grader_sha256: string;
  gold_files: string[];
  /** Present iff type is documentation. */
  doc?: DocSpec;
};

type Check = (value: unknown) => boolean;
const SHA = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const RUN = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$/;
const UNIT = /^(rule:[a-z0-9][a-z0-9-]*|[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*(@[0-9a-f]{7,40})?)$/;
const WORD = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]*(\/[A-Za-z0-9][A-Za-z0-9._+-]*)*$/;
const TASK_ID = /^fx[1-9]\d*$/;
const REL_PATH = /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._+\/-]+$/;

const text: Check = (v) => typeof v === "string" && v.trim() !== "" && v === v.trim();
const match = (re: RegExp): Check => (v) => typeof v === "string" && re.test(v);
const oneOf = (values: readonly string[]): Check => (v) => typeof v === "string" && values.includes(v);
const int = (min: number, max = Number.MAX_SAFE_INTEGER): Check => (v) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const real = (min: number, max: number): Check => (v) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const orNull = (check: Check): Check => (v) => v === null || check(v);
const uniqueList = (item: Check): Check => (v) => Array.isArray(v) && v.length > 0 && v.every(item) && new Set(v.map((x) => JSON.stringify(x))).size === v.length;
const isDate: Check = (v) => {
  if (typeof v !== "string" || !DATE.test(v)) return false;
  const time = new Date(`${v}T00:00:00Z`).getTime();
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(v);
};

function checkFields(value: unknown, spec: Record<string, Check>, optional: ReadonlySet<string> = new Set()): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return ["not a JSON object"];
  const record = value as Record<string, unknown>;
  const errors: string[] = [];
  for (const [field, check] of Object.entries(spec)) {
    if (!(field in record)) {
      if (!optional.has(field)) errors.push(`missing field ${field}`);
    } else if (!check(record[field])) errors.push(`bad value for ${field}`);
  }
  for (const field of Object.keys(record)) if (!(field in spec)) errors.push(`unknown field ${field}`);
  return errors;
}

const count = orNull(int(0));
const METRIC_CHECKS: Record<MetricField, Check> = {
  cost_usd: orNull(real(0, 1e6)),
  input_tokens: count,
  output_tokens: count,
  cache_read_tokens: count,
  cache_write_tokens: count,
  wall_s: orNull(real(0, 1e7)),
  turns: count,
  files_changed: count,
  lines_added: count,
  lines_removed: count,
  complexity_delta: orNull(int(-1e9, 1e9)),
  comment_density: orNull(real(0, 1)),
  one_caller_defs: count,
  out_of_scope_files: count,
  test_edits: count,
  debug_lines: count,
  network_denied: count,
};
const OPTIONAL_METRIC_CHECKS: Record<OptionalMetricField, Check> = { upstream_attempts: count };
const DOC_METRIC_CHECKS: Record<DocMetricField, Check> = {
  facts_found: int(0),
  facts_total: int(1),
  wrong_facts: int(0),
  words: int(0),
  words_per_fact: orNull(real(0, 1e9)),
  mean_sentence_words: orNull(real(0, 1e9)),
  long_sentences: int(0),
  slop_hits: count,
};
const checkMetrics: Check = (v) => {
  if (checkFields(v, { ...METRIC_CHECKS, ...OPTIONAL_METRIC_CHECKS, ...DOC_METRIC_CHECKS }, new Set([...OPTIONAL_METRIC_FIELDS, ...DOC_METRIC_FIELDS])).length) return false;
  const present = DOC_METRIC_FIELDS.filter((f) => f in (v as object)).length;
  if (present === 0) return true;
  const m = v as Record<DocMetricField, number>;
  return present === DOC_METRIC_FIELDS.length && m.facts_found <= m.facts_total && m.wrong_facts <= m.facts_total;
};
const KEY = /^[a-z0-9][a-z0-9_-]*$/;
const probability = orNull(real(0, 1));
const scoreMap: Check = (v) =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.entries(v).every(([k, p]) => KEY.test(k) && probability(p));
const judgeScores: Check = (v) => checkFields(v, { model: orNull(match(MODEL_ID)), rules: scoreMap, facts: scoreMap, pairwise: probability }).length === 0;
const trialJudges: Check = (v) => checkFields(v, { jev: judgeScores, basal: judgeScores }, new Set(["jev", "basal"])).length === 0;
const modelSpec: Check = (v) => checkFields(v, { harness: match(WORD), model: match(MODEL_ID), effort: match(WORD) }).length === 0;

const PREREG: Record<keyof Prereg, Check> = {
  schema: (v) => v === 2,
  kind: (v) => v === "prereg",
  run: match(RUN),
  date: isDate,
  unit: match(UNIT),
  arms: uniqueList(match(WORD)),
  tasks: uniqueList(match(TASK_ID)),
  models: uniqueList(modelSpec),
  trials_per_task: int(1),
  margin_pp: (v) => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 100,
  primary: (v) => v === "rig-none",
  seed: int(0, 2 ** 32 - 1),
};
const TRIAL: Record<string, Check> = {
  schema: (v) => v === 2,
  kind: (v) => v === "trial",
  run: match(RUN),
  date: isDate,
  unit: match(UNIT),
  arm: match(WORD),
  task: match(TASK_ID),
  task_sha256: match(SHA),
  grader_sha256: match(SHA),
  harness: match(WORD),
  harness_version: match(WORD),
  model: match(MODEL_ID),
  effort: match(WORD),
  trial: int(1),
  replaces: int(1),
  max_time_s: int(1),
  outcome: oneOf(["pass", "fail", "invalid"]),
  invalid_reason: oneOf(INVALID_REASONS),
  failure_class: oneOf(FAILURE_CLASSES),
  metrics: checkMetrics,
  diff_sha256: match(SHA),
  judges: trialJudges,
};
const CALIBRATION: Record<keyof Calibration, Check> = {
  schema: (v) => v === 2,
  kind: (v) => v === "calibration",
  task: match(TASK_ID),
  model: match(MODEL_ID),
  harness: match(WORD),
  effort: match(WORD),
  k: int(0),
  n: int(1),
  status: oneOf(["ok", "ceiling", "floor", "screen"]),
};
const AUDIT: Record<keyof Audit, Check> = {
  schema: (v) => v === 2,
  kind: (v) => v === "audit",
  run: match(RUN),
  task: match(TASK_ID),
  arm: match(WORD),
  trial: int(1),
  reviewer: match(MODEL_ID),
  verdict: oneOf(["correct", "incorrect", "unknown"]),
};
const GRADER_CHECK: Record<keyof GraderCheck, Check> = {
  schema: (v) => v === 2,
  kind: (v) => v === "grader-check",
  task: match(TASK_ID),
  grader_sha256: match(SHA),
  good_pass: int(0),
  good_total: int(1),
  bad_fail: int(0),
  bad_total: int(1),
};

/** Fewer calibration trials than this never exclude a task (G3). */
export const MIN_CALIBRATION_TRIALS = 3;

/** The status that k passes of n calibration trials earn: screen when n < 3, else ok iff 0.2 <= k/n <= 0.8. */
export function calibrationStatus(k: number, n: number): Calibration["status"] {
  if (n < MIN_CALIBRATION_TRIALS) return "screen";
  const rate = k / n;
  return rate < 0.2 ? "floor" : rate > 0.8 ? "ceiling" : "ok";
}

/** True when the grader passed every good reference patch and failed every bad one (G2). */
export const graderCheckPasses = (c: GraderCheck): boolean => c.good_pass === c.good_total && c.bad_fail === c.bad_total;

/** Problems with one parsed ledger line on its own. An empty list means the shape is valid. */
export function validateLedgerLine(value: unknown): string[] {
  const kind = typeof value === "object" && value !== null ? (value as { kind?: unknown }).kind : undefined;
  if (kind === "prereg") {
    const errors = checkFields(value, PREREG, new Set(["margin_pp"]));
    if (errors.length) return errors;
    const p = value as Prereg;
    if (!p.run.startsWith(`${p.date}-`)) errors.push("run must start with the date");
    if (!p.arms.includes("rig") || !p.arms.includes("none")) errors.push("arms must include rig and none");
    return errors;
  }
  if (kind === "trial") {
    const errors = checkFields(value, TRIAL, new Set(["invalid_reason", "failure_class", "replaces", "max_time_s", "judges"]));
    if (errors.length) return errors;
    const t = value as Record<string, unknown>;
    if (("invalid_reason" in t) !== (t.outcome === "invalid")) errors.push("invalid_reason comes only, and always, with outcome invalid");
    if (("failure_class" in t) !== (t.outcome === "fail")) errors.push("failure_class comes only, and always, with outcome fail");
    return errors;
  }
  if (kind === "calibration") {
    const errors = checkFields(value, CALIBRATION);
    if (errors.length) return errors;
    const c = value as Calibration;
    if (c.k > c.n) errors.push("k is larger than n");
    else if (c.status !== calibrationStatus(c.k, c.n)) errors.push(`status must be ${calibrationStatus(c.k, c.n)} for k/n = ${c.k}/${c.n}`);
    return errors;
  }
  if (kind === "audit") return checkFields(value, AUDIT);
  if (kind === "grader-check") {
    const errors = checkFields(value, GRADER_CHECK);
    if (errors.length) return errors;
    const g = value as GraderCheck;
    if (g.good_pass > g.good_total) errors.push("good_pass is larger than good_total");
    if (g.bad_fail > g.bad_total) errors.push("bad_fail is larger than bad_total");
    return errors;
  }
  return ["kind must be prereg, trial, calibration, audit or grader-check"];
}

export const sameModel = (a: ModelSpec, b: ModelSpec): boolean => a.harness === b.harness && a.model === b.model && a.effort === b.effort;
export const modelKey = (m: ModelSpec): string => `${m.harness}/${m.model}@${m.effort}`;
const trialKey = (run: string, arm: string, task: string, trial: number, m?: ModelSpec): string =>
  [run, arm, task, trial, m ? modelKey(m) : ""].join("|");

/**
 * Problems with a line given the lines before it: the links a trial or an audit must have to an earlier line. A trial
 * numbered above trials_per_task must rerun an earlier infra-error trial of its cell, and each trial is rerun at most once.
 */
function linkProblems(
  line: LedgerLine, preregs: Map<string, Prereg>, trials: Set<string>, audited: Set<string>, seen: Map<string, Trial>, replaced: Set<string>,
): string[] {
  if (line.kind === "prereg") return preregs.has(line.run) ? [`run ${line.run} already has a prereg`] : [];
  if (line.kind === "trial") {
    const p = preregs.get(line.run);
    if (!p) return [`run ${line.run} has no earlier prereg`];
    const errors: string[] = [];
    if (line.unit !== p.unit) errors.push(`unit ${line.unit} differs from the prereg unit ${p.unit}`);
    if (!p.arms.includes(line.arm)) errors.push(`arm ${line.arm} is not in the prereg`);
    if (!p.tasks.includes(line.task)) errors.push(`task ${line.task} is not in the prereg`);
    if (!p.models.some((m) => m.harness === line.harness && m.effort === line.effort)) errors.push(`no prereg model runs on ${line.harness} at ${line.effort}`);
    if (line.replaces === undefined) {
      if (line.trial > p.trials_per_task) errors.push(`trial ${line.trial} is above trials_per_task ${p.trials_per_task} and replaces no trial`);
    } else {
      if (line.trial > 2 * p.trials_per_task) errors.push(`trial ${line.trial} is above 2 x trials_per_task ${p.trials_per_task}`);
      const target = trialKey(line.run, line.arm, line.task, line.replaces, line);
      const earlier = seen.get(target);
      if (!earlier) errors.push(`replaces ${line.replaces}, which is no earlier trial of the same cell and model`);
      else if (!(earlier.outcome === "invalid" && earlier.invalid_reason === "infra-error") && !(earlier.outcome === "fail" && earlier.failure_class === "timeout")) errors.push(`replaces ${line.replaces}, which is neither an infra-error trial nor a timeout`);
      else if (earlier.outcome === "fail" && (line.max_time_s ?? 0) <= (earlier.max_time_s ?? DEFAULT_MAX_TIME_S)) errors.push(`replaces timeout trial ${line.replaces}, so max_time_s must exceed ${earlier.max_time_s ?? DEFAULT_MAX_TIME_S}`);
      else if (replaced.has(target)) errors.push(`trial ${line.replaces} is already replaced`);
    }
    if (seen.has(trialKey(line.run, line.arm, line.task, line.trial, line))) errors.push("duplicate of an earlier trial");
    return errors;
  }
  if (line.kind === "audit") {
    const key = trialKey(line.run, line.arm, line.task, line.trial);
    if (!trials.has(key)) return [`audit names no earlier trial (${key})`];
    if (audited.has(`${key}|${line.reviewer}`)) return ["duplicate of an earlier audit"];
  }
  return [];
}

const VERSION_PAIR = /"harness_version"\s*:\s*"((?:[^"\\]|\\.)*)"/g;

/**
 * What the privacy scan finds in one ledger line. harness_version is exempt from the IP address rule only, so a
 * four-part version such as 1.2.3.4 is accepted. The scan reads the raw bytes, which keep every value of a duplicate
 * key, and the re-serialized value, which resolves JSON escapes.
 */
function linePrivacy(raw: string, value: unknown): string[] {
  const findings = new Set(scanPrivacy(raw.replace(VERSION_PAIR, '"harness_version":""')));
  const versions = [...raw.matchAll(VERSION_PAIR)].map((m) => m[1]);
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const { harness_version: version, ...rest } = value as Record<string, unknown>;
    for (const f of scanPrivacy(JSON.stringify(rest))) findings.add(f);
    if (version !== undefined) versions.push(JSON.stringify(version));
  } else for (const f of scanPrivacy(JSON.stringify(value))) findings.add(f);
  for (const version of versions) for (const f of scanPrivacy(version)) if (f !== "IP address") findings.add(f);
  return [...findings];
}

/**
 * Parse ledger.jsonl. Throws with the line number of the first line that is not valid JSON, carries a private host,
 * path or address, fails the schema, or breaks a link to an earlier line. A missing margin_pp reads as 15.
 */
export function parseLedger(content: string): LedgerLine[] {
  const lines: LedgerLine[] = [];
  const preregs = new Map<string, Prereg>();
  const trials = new Set<string>();
  const seen = new Map<string, Trial>();
  const replaced = new Set<string>();
  const audited = new Set<string>();
  content.split("\n").forEach((raw, index) => {
    if (raw === "") return;
    const where = `ledger line ${index + 1}`;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error(`${where}: not valid JSON`);
    }
    const privacy = linePrivacy(raw, value);
    if (privacy.length) throw new Error(`${where}: ${privacy.join("; ")}`);
    const shape = validateLedgerLine(value);
    if (shape.length) throw new Error(`${where}: ${shape.join("; ")}`);
    const line = value as LedgerLine;
    if (line.kind === "prereg" && !("margin_pp" in line)) (line as Prereg).margin_pp = 15;
    const links = linkProblems(line, preregs, trials, audited, seen, replaced);
    if (links.length) throw new Error(`${where}: ${links.join("; ")}`);
    if (line.kind === "prereg") preregs.set(line.run, line);
    if (line.kind === "trial") {
      trials.add(trialKey(line.run, line.arm, line.task, line.trial));
      seen.set(trialKey(line.run, line.arm, line.task, line.trial, line), line);
      if (line.replaces !== undefined) replaced.add(trialKey(line.run, line.arm, line.task, line.replaces, line));
    }
    if (line.kind === "audit") audited.add(`${trialKey(line.run, line.arm, line.task, line.trial)}|${line.reviewer}`);
    lines.push(line);
  });
  return lines;
}

export function readLedger(path: string): LedgerLine[] {
  return parseLedger(readFileSync(path, "utf8"));
}

/**
 * Append one line to the ledger at `path`. Parses the existing ledger plus the new line first and throws without
 * writing when the result is not a valid ledger. A missing file counts as an empty ledger.
 */
export function appendLedgerLine(path: string, line: LedgerLine): void {
  const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
  const text = `${existing === "" || existing.endsWith("\n") ? "" : "\n"}${JSON.stringify(line)}\n`;
  parseLedger(existing + text);
  appendFileSync(path, text);
}

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };

function git(root: string, args: string[]): string | null {
  const run = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: GIT_ENV });
  return run.status === 0 ? run.stdout : null;
}

/**
 * Why the git history of the ledger is not append-only, or null when it is. Each committed version must be a prefix
 * of the next one and of the working tree. A shallow clone that shows one commit compares nothing, so that fails too.
 */
export function ledgerGitProblem(root: string, file = LEDGER_FILE): string | null {
  const log = git(root, ["log", "--reverse", "--format=%H", "--", file]);
  if (log === null) return "git log failed";
  const commits = log.split("\n").filter(Boolean);
  if (git(root, ["rev-parse", "--is-shallow-repository"])?.trim() === "true" && commits.length <= 1) {
    return `${file} has ${commits.length} commit in a shallow clone, so the append-only check compares nothing. Check out with fetch-depth: 0.`;
  }
  let previous = "";
  for (const sha of commits) {
    const version = git(root, ["show", `${sha}:${file}`]);
    if (version === null) return `${file} was deleted in ${sha}`;
    if (!version.startsWith(previous)) return `commit ${sha} edited or removed an earlier ledger line`;
    previous = version;
  }
  return readFileSync(join(root, file), "utf8").startsWith(previous) ? null : "the working tree edited or removed a committed ledger line";
}

const regexSource: Check = (v) => {
  if (!text(v)) return false;
  try {
    new RegExp(v as string, "i");
    return true;
  } catch {
    return false;
  }
};
const docFact: Check = (v) =>
  checkFields(v, { id: match(KEY), pattern: regexSource, wrong: uniqueList(regexSource), claim: text }, new Set(["wrong", "claim"])).length === 0;
const docSpec: Check = (v) => {
  if (checkFields(v, { facts: uniqueList(docFact), max_words: int(1) }, new Set(["max_words"])).length) return false;
  const ids = (v as DocSpec).facts.map((f) => f.id);
  return new Set(ids).size === ids.length;
};

/** Problems with one parsed task.json. `dirName` is the name of its folder under evals/tasks/, which must equal the id. */
export function validateTask(value: unknown, dirName?: string): string[] {
  const errors = checkFields(value, {
    id: match(TASK_ID),
    type: oneOf(TASK_TYPES),
    source: (v) => checkFields(v, { benchmark: text, instance: text, license: text }).length === 0,
    prompt_file: match(REL_PATH),
    grader_sha256: match(SHA),
    gold_files: uniqueList(match(REL_PATH)),
    doc: docSpec,
  }, new Set(["doc"]));
  if (errors.length) return errors;
  const task = value as Task;
  if ((task.doc !== undefined) !== (task.type === "documentation")) errors.push("doc comes only, and always, with type documentation");
  if (dirName !== undefined && task.id !== dirName) errors.push(`id ${task.id} differs from its folder ${dirName}`);
  return errors;
}

/** Parse a task.json. Throws with every problem when the file is not valid JSON or fails the schema. */
export function parseTask(content: string, dirName?: string): Task {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new Error("task.json: not valid JSON");
  }
  const errors = validateTask(value, dirName);
  if (errors.length) throw new Error(`task.json: ${errors.join("; ")}`);
  return value as Task;
}
