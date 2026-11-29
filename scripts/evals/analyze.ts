// scripts/evals/analyze.ts — the gates and the decision rule of docs/design/evals-v2.md for one run and one model.
// Every gate is computed. The label is the first failing gate in the order G1, G2, G4, G3, so an invalid label always
// outranks Inconclusive; with all four passing it is the verdict of the primary comparison, rig minus none.

import {
  type Audit, type Calibration, DOC_METRIC_FIELDS, type DocMetricField, type GraderCheck, graderCheckPasses, INVALID_REASONS, type InvalidReason,
  type LedgerLine, METRIC_FIELDS, MIN_CALIBRATION_TRIALS, type MetricField, type ModelSpec, OPTIONAL_METRIC_FIELDS, type OptionalMetricField, type Prereg,
  sameModel, type Trial,
} from "./ledger.ts";

export const RESAMPLES = 10000;
/**
 * The fewest informative tasks per trials_per_task: the smallest tested pool at which the percentile bootstrap gives
 * false Helps and Hurts verdicts at most 8 % of the time with no true effect (Appendix C of the design).
 */
export const MIN_INFORMATIVE_TASKS: Readonly<Record<number, number>> = { 1: 20, 3: 20 };
/** A trials_per_task with no measurement takes the largest measured floor. */
export const minInformativeTasks = (trialsPerTask: number): number =>
  MIN_INFORMATIVE_TASKS[trialsPerTask] ?? Math.max(...Object.values(MIN_INFORMATIVE_TASKS));
/** G3 pool rule: the none-arm pass rate of the run over the informative tasks must lie in this band, ends included. */
export const POOL_BAND = { floor: 0.2, ceiling: 0.8 } as const;
/** Each run needs an audit of min(failed trials, MAX_AUDITS) distinct failed trials. */
export const MAX_AUDITS = 10;
export const COSTS_MORE_RATIO = 1.2;

/** Invalid reasons that fail G1 at any count. infra-error is the only reason a rerun may replace. */
export const CONTAMINATION = INVALID_REASONS.filter((r): r is Exclude<InvalidReason, "infra-error"> => r !== "infra-error");

export type Verdict = "Helps" | "Hurts" | "No effect" | "Inconclusive";
export type Label =
  | Verdict
  | "Invalid: run"
  | `Invalid: run (${(typeof CONTAMINATION)[number] | "missing trials"})`
  | "Invalid: grader"
  | "Invalid: grader (not audited)"
  | "Inconclusive: too few informative tasks"
  | "Uninformative: pool ceiling"
  | "Uninformative: pool floor";

export type Interval = { mean: number; lower: number; upper: number };
/** rig_ahead and rig_behind count the discordant tasks: rig's pass rate above, or below, the other arm's. */
export type Comparison = Interval & {
  against: "none" | "placebo"; tasks: number; rig_ahead: number; rig_behind: number; verdict: Verdict; tasks_needed: number | null;
};
export type MetricDiff = { metric: MetricField | OptionalMetricField | DocMetricField; tasks: number; interval: Interval | null };
/** The geometric mean of the per-task rig/none cost ratio. `dropped` tasks had a zero cost in one arm; NaN when all did. */
export type CostRatio = Interval & { tasks: number; dropped: number; costs_more: boolean };
/** pass and valid count the trials the analysis uses; invalid counts every invalid trial of the cell, replaced or not. */
export type ArmCount = { pass: number; valid: number; invalid: number };
/** calibration sums the passes k of n trials over every calibration line of the task and model before the prereg. */
export type TaskRow = { task: string; calibration: { k: number; n: number } | null; arms: Record<string, ArmCount> };

export type Gates = {
  /** Each list holds the problems the gate found. An empty list means the gate passed. */
  G1: string[];
  G2: string[];
  G3: string[];
  G4: string[];
  /** The tasks the G3 task rule excluded. */
  uninformative: { task: string; status: "ceiling" | "floor" }[];
};

export type Result = {
  run: string;
  model: ModelSpec;
  margin_pp: number;
  label: Label;
  /** The problem behind an invalid or too-few label, prefixed with its gate. null when the label is a verdict. */
  reason: string | null;
  gates: Gates;
  informative: string[];
  tasks: TaskRow[];
  primary: Comparison | null;
  placebo: Comparison | null;
  secondary: MetricDiff[];
  cost: CostRatio | null;
};

/** mulberry32: a small seeded PRNG with uniform output in [0, 1). */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One PRNG stream per statistic, so adding or removing one statistic never moves the interval of another. */
export function stream(seed: number, name: string): () => number {
  let h = 0x811c9dc5;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return prng((seed ^ h) >>> 0);
}

function quantile(sorted: number[], p: number): number {
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/**
 * The 95 % percentile bootstrap interval of `statistic` over the units (tasks), resampled with replacement.
 * Deterministic for a given seed and stream name.
 */
export function bootstrap<T>(units: T[], statistic: (sample: T[]) => number, seed: number, name: string, resamples = RESAMPLES): Interval {
  const random = stream(seed, name);
  const stats: number[] = [];
  for (let r = 0; r < resamples; r++) {
    const sample = units.map(() => units[Math.floor(random() * units.length)]);
    stats.push(statistic(sample));
  }
  stats.sort((a, b) => a - b);
  return { mean: statistic(units), lower: quantile(stats, 0.025), upper: quantile(stats, 0.975) };
}

const average = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;

/** The decision rule. Helps and Hurts are checked before No effect, so an interval such as [1, 10] is Helps. */
export function decide(interval: Interval, marginPp: number): Verdict {
  if (interval.lower > 0) return "Helps";
  if (interval.upper < 0) return "Hurts";
  if (interval.lower >= -marginPp && interval.upper <= marginPp) return "No effect";
  return "Inconclusive";
}

/**
 * How many tasks would close an Inconclusive interval, assuming the half-width shrinks with the square root of the
 * task count and the mean stays put. The target half-width is the larger of |mean| (to exclude 0) and
 * margin - |mean| (to fit within the margin). null when neither target is above 0.
 */
export function tasksNeeded(interval: Interval, tasks: number, marginPp: number): number | null {
  const half = (interval.upper - interval.lower) / 2;
  const target = Math.max(Math.abs(interval.mean), marginPp - Math.abs(interval.mean));
  if (half <= 0 || target <= 0) return null;
  return Math.max(tasks + 1, Math.ceil(tasks * (half / target) ** 2));
}

/** Paired comparison of rig against `against`: per task pass-rate difference in points, mean over tasks, bootstrap CI. */
export function compare(diffsPp: number[], against: Comparison["against"], marginPp: number, seed: number): Comparison {
  const interval = bootstrap(diffsPp, average, seed, `primary:rig-${against}`);
  const verdict = decide(interval, marginPp);
  return {
    against, tasks: diffsPp.length, rig_ahead: diffsPp.filter((d) => d > 0).length, rig_behind: diffsPp.filter((d) => d < 0).length, ...interval, verdict,
    tasks_needed: verdict === "Inconclusive" ? tasksNeeded(interval, diffsPp.length, marginPp) : null,
  };
}

type Gate = "G1" | "G2" | "G3" | "G4";
const GATE_ORDER: Gate[] = ["G1", "G2", "G4", "G3"];
const trialName = (t: { arm: string; task: string; trial: number }): string => `${t.arm}/${t.task}#${t.trial}`;
const slot = (t: { arm: string; task: string; trial: number }): string => `${t.arm}|${t.task}|${t.trial}`;

/**
 * The gates, the per-task table and the comparisons for one preregistered model of one run. Grader-checks and
 * calibrations count only when they come before the prereg of the run in ledger order.
 */
export function analyze(lines: LedgerLine[], run: string, model: ModelSpec): Result {
  const prereg = lines.find((l): l is Prereg => l.kind === "prereg" && l.run === run);
  if (!prereg) throw new Error(`run ${run} has no prereg`);
  if (!prereg.models.some((m) => sameModel(m, model))) throw new Error(`model ${model.model} is not preregistered in ${run}`);
  const beforePrereg = lines.slice(0, lines.indexOf(prereg));
  const runTrials = lines.filter((l): l is Trial => l.kind === "trial" && l.run === run);
  const unrequested = (t: Trial): boolean => t.harness === model.harness && t.effort === model.effort && !prereg.models.some((m) => sameModel(m, t));
  const ofModel = runTrials.filter((t) => sameModel(t, model) || unrequested(t));
  const trials = runTrials.filter((t) => sameModel(t, model));
  const replaced = new Set(trials.flatMap((t) => (t.replaces === undefined ? [] : [slot({ ...t, trial: t.replaces })])));
  const used = trials.filter((t) => !replaced.has(slot(t)));
  const calibrations = beforePrereg.filter((l): l is Calibration => l.kind === "calibration");
  const graderChecks = beforePrereg.filter((l): l is GraderCheck => l.kind === "grader-check");
  const audits = lines.filter((l): l is Audit => l.kind === "audit" && l.run === run);
  const gates: Gates = { G1: [], G2: [], G3: [], G4: [], uninformative: [] };
  const labels: Partial<Record<Gate, Label>> = {};
  const fail = (gate: Gate, label: Label, problem: string): void => {
    gates[gate].push(problem);
    labels[gate] ??= label;
  };

  // G1 run: no echoed model other than a preregistered one, no contaminated trial at any count, exactly
  // trials_per_task valid trials per cell after reruns, and no task or grader that changed during the run.
  const echoed = ofModel.filter(unrequested);
  if (echoed.length) fail("G1", "Invalid: run (model-mismatch)", `${echoed.length} trials echoed an unrequested model (${[...new Set(echoed.map((t) => t.model))].join(", ")})`);
  for (const reason of CONTAMINATION) {
    const hit = ofModel.filter((t) => t.outcome === "invalid" && t.invalid_reason === reason);
    if (hit.length) fail("G1", `Invalid: run (${reason})`, `${hit.length} trials invalid with ${reason} (${hit.map(trialName).join(", ")})`);
  }
  const tasks: TaskRow[] = prereg.tasks.map((task) => {
    const arms: Record<string, ArmCount> = {};
    for (const arm of prereg.arms) {
      const cell = used.filter((t) => t.task === task && t.arm === arm && t.outcome !== "invalid");
      const invalid = trials.filter((t) => t.task === task && t.arm === arm && t.outcome === "invalid").length;
      arms[arm] = { pass: cell.filter((t) => t.outcome === "pass").length, valid: cell.length, invalid };
      if (cell.length !== prereg.trials_per_task) {
        fail("G1", "Invalid: run (missing trials)", `cell ${arm}/${task} has ${cell.length} of ${prereg.trials_per_task} valid trials`);
      }
    }
    const ofTask = calibrations.filter((c) => c.task === task && sameModel(c, model));
    const calibration = ofTask.length ? { k: ofTask.reduce((s, c) => s + c.k, 0), n: ofTask.reduce((s, c) => s + c.n, 0) } : null;
    return { task, calibration, arms };
  });
  for (const task of prereg.tasks) {
    const ofTask = runTrials.filter((t) => t.task === task);
    if (new Set(ofTask.map((t) => t.task_sha256)).size > 1) fail("G1", "Invalid: run", `task ${task} changed during the run`);
    if (new Set(ofTask.map((t) => t.grader_sha256)).size > 1) fail("G1", "Invalid: run", `the grader of ${task} changed during the run`);
  }

  // G2 grader: the grader the trials used needs a check before the prereg, and no check of it before the prereg failed.
  for (const task of prereg.tasks) {
    const sha = runTrials.find((t) => t.task === task)?.grader_sha256;
    if (sha === undefined) continue;
    const checks = graderChecks.filter((g) => g.task === task && g.grader_sha256 === sha);
    if (!checks.length) fail("G2", "Invalid: grader", `task ${task} has no grader-check for its grader before the prereg`);
    else if (!checks.every(graderCheckPasses)) fail("G2", "Invalid: grader", `the grader of ${task} failed a check before the prereg`);
  }

  // G4 failure audit. Audit lines name no model, so the audit is per run: a correct verdict on any failed trial of the
  // run blocks, and the run needs audits of min(failed trials, MAX_AUDITS) distinct failed trials.
  const failed = new Set(runTrials.filter((t) => t.outcome === "fail").map(slot));
  for (const audit of audits.filter((a) => a.verdict === "correct" && failed.has(slot(a)))) {
    fail("G4", "Invalid: grader", `${audit.reviewer} judged failed trial ${trialName(audit)} a correct fix`);
  }
  const audited = new Set(audits.map(slot).filter((s) => failed.has(s))).size;
  const needed = Math.min(failed.size, MAX_AUDITS);
  if (audited < needed) fail("G4", "Invalid: grader (not audited)", `${audited} of ${failed.size} failed trials audited, ${needed} needed`);

  // G3 task rule: a task is excluded only when its calibration before the prereg has at least MIN_CALIBRATION_TRIALS
  // trials and every one passed (ceiling) or failed (floor). A task with fewer calibration trials, or none, stays in.
  for (const { task, calibration: c } of tasks) {
    if (c && c.n >= MIN_CALIBRATION_TRIALS && (c.k === 0 || c.k === c.n)) gates.uninformative.push({ task, status: c.k === 0 ? "floor" : "ceiling" });
  }
  const rows = tasks.filter((r) => !gates.uninformative.some((u) => u.task === r.task));
  const informative = rows.map((r) => r.task);
  const floor = minInformativeTasks(prereg.trials_per_task);
  if (informative.length < floor) {
    fail("G3", "Inconclusive: too few informative tasks", `${informative.length} informative tasks, at least ${floor} needed`);
  }
  // G3 pool rule: the none-arm pass rate of the run, over the informative tasks, lies within POOL_BAND.
  const none = rows.reduce((s, r) => ({ pass: s.pass + r.arms.none.pass, valid: s.valid + r.arms.none.valid }), { pass: 0, valid: 0 });
  const poolRate = none.pass / none.valid;
  const pool = `the none-arm pass rate ${none.pass}/${none.valid} over the informative tasks`;
  if (poolRate < POOL_BAND.floor) fail("G3", "Uninformative: pool floor", `${pool} is below ${POOL_BAND.floor}`);
  if (poolRate > POOL_BAND.ceiling) fail("G3", "Uninformative: pool ceiling", `${pool} is above ${POOL_BAND.ceiling}`);

  const base = { run, model, margin_pp: prereg.margin_pp, gates, informative, tasks, primary: null, placebo: null, secondary: [], cost: null };
  const failing = GATE_ORDER.find((gate) => gates[gate].length);
  if (failing) return { ...base, label: labels[failing] as Label, reason: `${failing}: ${gates[failing][0]}` };

  const rate = (c: ArmCount): number => c.pass / c.valid;
  const diffs = (against: string): number[] => rows.map((r) => (rate(r.arms.rig) - rate(r.arms[against])) * 100);
  const primary = compare(diffs("none"), "none", prereg.margin_pp, prereg.seed);
  const placebo = prereg.arms.includes("placebo") ? compare(diffs("placebo"), "placebo", prereg.margin_pp, prereg.seed) : null;

  const valid = used.filter((t) => t.outcome !== "invalid" && informative.includes(t.task));
  const armMean = (task: string, arm: string, metric: MetricDiff["metric"]): number | null => {
    const values = valid.filter((t) => t.task === task && t.arm === arm).map((t) => t.metrics[metric]).filter((v): v is number => typeof v === "number");
    return values.length ? average(values) : null;
  };
  const pairs = (metric: MetricDiff["metric"]): [number, number][] =>
    informative.flatMap((task) => {
      const rig = armMean(task, "rig", metric);
      const none = armMean(task, "none", metric);
      return rig === null || none === null ? [] : [[rig, none] as [number, number]];
    });
  // Optional and doc metrics join the secondary metrics only when a trial of the run carries them. Judge scores never join.
  const optional = OPTIONAL_METRIC_FIELDS.filter((f) => valid.some((t) => f in t.metrics));
  const docFields = valid.some((t) => "words" in t.metrics) ? DOC_METRIC_FIELDS : [];
  const secondary = [...METRIC_FIELDS, ...optional, ...docFields].map((metric): MetricDiff => {
    const diffs = pairs(metric).map(([rig, none]) => rig - none);
    return { metric, tasks: diffs.length, interval: diffs.length ? bootstrap(diffs, average, prereg.seed, `metric:${metric}`) : null };
  });
  return { ...base, label: primary.verdict, reason: null, primary, placebo, secondary, cost: costRatio(pairs("cost_usd"), prereg.seed) };
}

/**
 * The cost ratio rig/none: a bootstrap of the mean per-task log(rig/none), exponentiated. A task with a zero cost in
 * either arm has no log ratio and is dropped. null when no task measured cost.
 */
export function costRatio(pairs: [number, number][], seed: number): CostRatio | null {
  if (!pairs.length) return null;
  const logs = pairs.filter(([rig, none]) => rig > 0 && none > 0).map(([rig, none]) => Math.log(rig / none));
  const dropped = pairs.length - logs.length;
  if (!logs.length) return { mean: Number.NaN, lower: Number.NaN, upper: Number.NaN, tasks: 0, dropped, costs_more: false };
  const log = bootstrap(logs, average, seed, "cost-ratio");
  const lower = Math.exp(log.lower);
  return { mean: Math.exp(log.mean), lower, upper: Math.exp(log.upper), tasks: logs.length, dropped, costs_more: lower > COSTS_MORE_RATIO };
}

/** One result per (run, preregistered model), in ledger order of the preregs and prereg order of the models. */
export function analyzeAll(lines: LedgerLine[]): Result[] {
  return lines.filter((l): l is Prereg => l.kind === "prereg").flatMap((p) => p.models.map((m) => analyze(lines, p.run, m)));
}
