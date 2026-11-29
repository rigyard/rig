// scripts/evals/analyze.ts — the gates and the decision rule of docs/design/evals-v2.md for one run and one model.
// Every gate is computed. The label is the first failing gate in the order G1, G2, G3, G4; with all four passing it is
// the verdict of the primary comparison, rig minus none.

import {
  type Audit, type Calibration, type GraderCheck, graderCheckPasses, type LedgerLine, METRIC_FIELDS, type MetricField, type ModelSpec, type Prereg,
  sameModel, type Trial,
} from "./ledger.ts";

export const RESAMPLES = 10000;
export const MIN_INFORMATIVE_TASKS = 5;
export const MAX_INVALID_SHARE = 0.1;
export const COSTS_MORE_RATIO = 1.2;

export type Verdict = "Helps" | "Hurts" | "No effect" | "Inconclusive";
export type Label = Verdict | "Invalid: run" | "Invalid: grader" | "Inconclusive: too few informative tasks";

export type Interval = { mean: number; lower: number; upper: number };
export type Comparison = Interval & { against: "none" | "placebo"; tasks: number; verdict: Verdict; tasks_needed: number | null };
export type MetricDiff = { metric: MetricField; tasks: number; interval: Interval | null };
export type CostRatio = Interval & { tasks: number; costs_more: boolean };
export type ArmCount = { pass: number; valid: number; invalid: number };
export type TaskRow = { task: string; calibration: Calibration["status"] | "missing"; arms: Record<string, ArmCount> };

export type Gates = {
  /** Each list holds the problems the gate found. An empty list means the gate passed. */
  G1: string[];
  G2: string[];
  G3: string[];
  G4: string[];
  uninformative: { task: string; status: Calibration["status"] | "missing" }[];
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
function stream(seed: number, name: string): () => number {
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
    against, tasks: diffsPp.length, ...interval, verdict,
    tasks_needed: verdict === "Inconclusive" ? tasksNeeded(interval, diffsPp.length, marginPp) : null,
  };
}

const latest = <T>(items: T[], match: (item: T) => boolean): T | undefined => items.findLast(match);

/** The gates, the per-task table and the comparisons for one preregistered model of one run. */
export function analyze(lines: LedgerLine[], run: string, model: ModelSpec): Result {
  const prereg = lines.find((l): l is Prereg => l.kind === "prereg" && l.run === run);
  if (!prereg) throw new Error(`run ${run} has no prereg`);
  if (!prereg.models.some((m) => sameModel(m, model))) throw new Error(`model ${model.model} is not preregistered in ${run}`);
  const runTrials = lines.filter((l): l is Trial => l.kind === "trial" && l.run === run);
  const trials = runTrials.filter((t) => sameModel(t, model));
  const calibrations = lines.filter((l): l is Calibration => l.kind === "calibration");
  const graderChecks = lines.filter((l): l is GraderCheck => l.kind === "grader-check");
  const audits = lines.filter((l): l is Audit => l.kind === "audit" && l.run === run);
  const gates: Gates = { G1: [], G2: [], G3: [], G4: [], uninformative: [] };

  // G1 run: echoed model, invalid share per cell, a task or grader that changed during the run.
  const unrequested = runTrials.filter(
    (t) => t.harness === model.harness && t.effort === model.effort && !prereg.models.some((m) => sameModel(m, t)),
  );
  if (unrequested.length) gates.G1.push(`${unrequested.length} trials echoed an unrequested model (${[...new Set(unrequested.map((t) => t.model))].join(", ")})`);
  const tasks: TaskRow[] = prereg.tasks.map((task) => {
    const arms: Record<string, ArmCount> = {};
    for (const arm of prereg.arms) {
      const cell = trials.filter((t) => t.task === task && t.arm === arm);
      const invalid = cell.filter((t) => t.outcome === "invalid").length;
      arms[arm] = { pass: cell.filter((t) => t.outcome === "pass").length, valid: cell.length - invalid, invalid };
      if (cell.length === 0) gates.G1.push(`cell ${arm}/${task} has no trials`);
      else if (invalid / cell.length > MAX_INVALID_SHARE) gates.G1.push(`cell ${arm}/${task} has ${invalid} of ${cell.length} trials invalid`);
    }
    const calibration = latest(calibrations, (c) => c.task === task && sameModel(c, model));
    return { task, calibration: calibration?.status ?? "missing", arms };
  });
  for (const task of prereg.tasks) {
    const ofTask = runTrials.filter((t) => t.task === task);
    if (new Set(ofTask.map((t) => t.task_sha256)).size > 1) gates.G1.push(`task ${task} changed during the run`);
    if (new Set(ofTask.map((t) => t.grader_sha256)).size > 1) gates.G1.push(`the grader of ${task} changed during the run`);
  }

  // G2 grader: the latest check of the grader the trials used must pass.
  for (const task of prereg.tasks) {
    const sha = runTrials.find((t) => t.task === task)?.grader_sha256;
    if (sha === undefined) continue;
    const check = latest(graderChecks, (g) => g.task === task && g.grader_sha256 === sha);
    if (!check) gates.G2.push(`task ${task} has no grader-check for its grader`);
    else if (!graderCheckPasses(check)) gates.G2.push(`the grader of ${task} failed its check`);
  }

  // G3 task: only tasks whose latest calibration is ok are informative.
  for (const row of tasks) if (row.calibration !== "ok") gates.uninformative.push({ task: row.task, status: row.calibration });
  const informative = tasks.filter((r) => r.calibration === "ok").map((r) => r.task);
  if (informative.length < MIN_INFORMATIVE_TASKS) gates.G3.push(`${informative.length} informative tasks, at least ${MIN_INFORMATIVE_TASKS} needed`);

  // G4 failure audit: a grader is a property of the task, so a correct verdict on any failed trial of the run counts.
  for (const audit of audits.filter((a) => a.verdict === "correct")) {
    const failed = runTrials.some((t) => t.task === audit.task && t.arm === audit.arm && t.trial === audit.trial && t.outcome === "fail");
    if (failed) gates.G4.push(`${audit.reviewer} judged failed trial ${audit.arm}/${audit.task}#${audit.trial} a correct fix`);
  }

  const base = { run, model, margin_pp: prereg.margin_pp, gates, informative, tasks, primary: null, placebo: null, secondary: [], cost: null };
  if (gates.G1.length) return { ...base, label: "Invalid: run", reason: `G1: ${gates.G1[0]}` };
  if (gates.G2.length) return { ...base, label: "Invalid: grader", reason: `G2: ${gates.G2[0]}` };
  if (gates.G3.length) return { ...base, label: "Inconclusive: too few informative tasks", reason: `G3: ${gates.G3[0]}` };
  if (gates.G4.length) return { ...base, label: "Invalid: grader", reason: `G4: ${gates.G4[0]}` };

  const rows = tasks.filter((r) => r.calibration === "ok");
  const rate = (c: ArmCount): number => c.pass / c.valid;
  const diffs = (against: string): number[] => rows.map((r) => (rate(r.arms.rig) - rate(r.arms[against])) * 100);
  const primary = compare(diffs("none"), "none", prereg.margin_pp, prereg.seed);
  const placebo = prereg.arms.includes("placebo") ? compare(diffs("placebo"), "placebo", prereg.margin_pp, prereg.seed) : null;

  const valid = trials.filter((t) => t.outcome !== "invalid" && informative.includes(t.task));
  const armMean = (task: string, arm: string, metric: MetricField): number | null => {
    const values = valid.filter((t) => t.task === task && t.arm === arm).map((t) => t.metrics[metric]).filter((v): v is number => v !== null);
    return values.length ? average(values) : null;
  };
  const pairs = (metric: MetricField): [number, number][] =>
    informative.flatMap((task) => {
      const rig = armMean(task, "rig", metric);
      const none = armMean(task, "none", metric);
      return rig === null || none === null ? [] : [[rig, none] as [number, number]];
    });
  const secondary = METRIC_FIELDS.map((metric): MetricDiff => {
    const diffs = pairs(metric).map(([rig, none]) => rig - none);
    return { metric, tasks: diffs.length, interval: diffs.length ? bootstrap(diffs, average, prereg.seed, `metric:${metric}`) : null };
  });
  const costPairs = pairs("cost_usd");
  const ratio = (sample: [number, number][]): number => {
    const none = sample.reduce((s, [, n]) => s + n, 0);
    return none === 0 ? Number.POSITIVE_INFINITY : sample.reduce((s, [r]) => s + r, 0) / none;
  };
  const costInterval = costPairs.length && costPairs.some(([, n]) => n > 0) ? bootstrap(costPairs, ratio, prereg.seed, "cost-ratio") : null;
  const cost = costInterval && { ...costInterval, tasks: costPairs.length, costs_more: costInterval.lower > COSTS_MORE_RATIO };

  return { ...base, label: primary.verdict, reason: null, primary, placebo, secondary, cost };
}

/** One result per (run, preregistered model), in ledger order of the preregs and prereg order of the models. */
export function analyzeAll(lines: LedgerLine[]): Result[] {
  return lines.filter((l): l is Prereg => l.kind === "prereg").flatMap((p) => p.models.map((m) => analyze(lines, p.run, m)));
}
