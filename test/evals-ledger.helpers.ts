// Builders for evals v2 ledgers. Each world passes every gate unless a test changes it.

import type { Audit, Calibration, GraderCheck, LedgerLine, ModelSpec, Prereg, Trial, TrialMetrics } from "../scripts/evals/ledger.ts";
import { METRIC_FIELDS } from "../scripts/evals/ledger.ts";

export const TASK_SHA = "a".repeat(64);
export const GRADER_SHA = "b".repeat(64);
export const DIFF_SHA = "c".repeat(64);
export const RUN = "2026-11-29-sample";
export const MODEL: ModelSpec = { harness: "omp", model: "tencent/hy4-flash", effort: "default" };

export const jsonl = (lines: unknown[]): string => lines.map((l) => `${JSON.stringify(l)}\n`).join("");

export function metrics(over: Partial<TrialMetrics> = {}): TrialMetrics {
  return { ...(Object.fromEntries(METRIC_FIELDS.map((f) => [f, 0])) as TrialMetrics), cost_usd: 0.01, ...over };
}

export function prereg(over: Partial<Prereg> = {}): Prereg {
  return {
    schema: 2, kind: "prereg", run: RUN, date: "2026-11-29", unit: "rule:sample", arms: ["none", "rig"], tasks: ["fx1"], models: [MODEL],
    trials_per_task: 3, margin_pp: 15, primary: "rig-none", seed: 42, ...over,
  };
}

export function trial(arm: string, task: string, n: number, outcome: Trial["outcome"], over: Record<string, unknown> = {}): Trial {
  const extra = outcome === "fail" ? { failure_class: "wrong-behavior" } : outcome === "invalid" ? { invalid_reason: "infra-error" } : {};
  return {
    schema: 2, kind: "trial", run: RUN, date: "2026-11-29", unit: "rule:sample", arm, task, task_sha256: TASK_SHA, grader_sha256: GRADER_SHA,
    harness: MODEL.harness, harness_version: "1.2.3", model: MODEL.model, effort: MODEL.effort, trial: n, outcome, metrics: metrics(),
    diff_sha256: DIFF_SHA, ...extra, ...over,
  } as Trial;
}

export const calibration = (task: string, k = 5, n = 10, status: Calibration["status"] = "ok"): Calibration => ({
  schema: 2, kind: "calibration", task, ...MODEL, k, n, status,
});

export const graderCheck = (task: string, ok = true): GraderCheck => ({
  schema: 2, kind: "grader-check", task, grader_sha256: GRADER_SHA, good_pass: ok ? 2 : 1, good_total: 2, bad_fail: 2, bad_total: 2,
});

export const audit = (task: string, arm: string, n: number, verdict: Audit["verdict"]): Audit => ({
  schema: 2, kind: "audit", run: RUN, task, arm, trial: n, reviewer: "human", verdict,
});

/** Passes per arm for one task, out of `trials` each. */
export type Spec = Record<string, number>;

/**
 * A full ledger: one prereg, then the trials (the first `passes[arm]` trials pass, the rest fail), an ok calibration
 * and a passing grader-check per task.
 */
export function world(specs: Spec[], options: { trials?: number; arms?: string[]; seed?: number } = {}): LedgerLine[] {
  const trials = options.trials ?? 3;
  const arms = options.arms ?? ["none", "rig"];
  const tasks = specs.map((_, i) => `fx${i + 1}`);
  const lines: LedgerLine[] = [prereg({ tasks, arms, trials_per_task: trials, seed: options.seed ?? 42 })];
  specs.forEach((spec, i) => {
    for (const arm of arms) for (let t = 1; t <= trials; t++) lines.push(trial(arm, tasks[i], t, t <= spec[arm] ? "pass" : "fail"));
  });
  for (const task of tasks) lines.push(calibration(task), graderCheck(task));
  return lines;
}
