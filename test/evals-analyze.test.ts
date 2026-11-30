// The gates of the evals give their labels in order G1, G2, G4, G3, and the bootstrap decision rule is deterministic,
// puts each interval in the right verdict, and gives few false Helps and Hurts verdicts at the task floor.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { analyze, bootstrap, compare, CONTAMINATION, costRatio, decide, minInformativeTasks, type Result, tasksNeeded } from "../scripts/evals/analyze.ts";
import { type LedgerLine, parseLedger, type Trial } from "../scripts/evals/ledger.ts";
import { audit, beforePrereg, calibration, graderCheck, jsonl, MODEL, metrics, RUN, type Spec, trial, world } from "./evals-ledger.helpers.ts";

/** Round-trips through the parser, so every crafted ledger is a ledger the parser accepts. */
const run = (lines: LedgerLine[]): Result => analyze(parseLedger(jsonl(lines)), RUN, MODEL);
const N = minInformativeTasks(3);
const same = (n: number, passes = 2): Spec[] => Array.from({ length: n }, () => ({ none: passes, rig: passes }));
/** rig passes every trial, none one of three, so the none-arm pool rate is 1/3. */
const helps = (n = N): Spec[] => Array.from({ length: n }, () => ({ none: 1, rig: 3 }));
/** The lines with every calibration of `task` replaced by `calibrations`, placed just before the prereg. */
const recalibrate = (lines: LedgerLine[], task: string, ...calibrations: LedgerLine[]): LedgerLine[] =>
  beforePrereg(lines.filter((l) => !(l.kind === "calibration" && l.task === task)), ...calibrations);
const swap = (lines: LedgerLine[], arm: string, task: string, n: number, by: Trial): LedgerLine[] =>
  lines.map((l) => (l.kind === "trial" && l.arm === arm && l.task === task && l.trial === n ? by : l));
const noisy: Spec[] = Array.from({ length: N }, (_, i) => [{ none: 0, rig: 2 }, { none: 2, rig: 0 }, { none: 1, rig: 2 }, { none: 2, rig: 1 }, { none: 1, rig: 1 }][i % 5]);

describe("gates", () => {
  test("a clean world with a big effect passes every gate", () => {
    const r = run(world(helps()));
    assert.deepEqual([r.gates.G1, r.gates.G2, r.gates.G3, r.gates.G4], [[], [], [], []]);
    assert.equal(r.label, "Helps");
    assert.equal(r.reason, null);
  });

  for (const reason of CONTAMINATION) {
    test(`G1: one trial invalid with ${reason} is Invalid: run (${reason}), even among 10 trials per cell`, () => {
      const lines = world(Array.from({ length: N }, () => ({ none: 0, rig: 10 })), { trials: 10 });
      const r = run(swap(lines, "rig", "fx2", 10, trial("rig", "fx2", 10, "invalid", { invalid_reason: reason })));
      assert.equal(r.label, `Invalid: run (${reason})`);
      assert.match(r.reason ?? "", new RegExp(`^G1: 1 trials invalid with ${reason} \\(rig/fx2#10\\)`));
    });
  }

  test("G1: an infra-error trial that is not rerun leaves the cell short: Invalid: run (missing trials)", () => {
    const r = run(swap(world(helps()), "rig", "fx2", 1, trial("rig", "fx2", 1, "invalid")));
    assert.equal(r.label, "Invalid: run (missing trials)");
    assert.match(r.reason ?? "", /^G1: cell rig\/fx2 has 2 of 3 valid trials/);
  });

  test("G1: a rerun replaces an infra-error trial, and the analysis uses the rerun", () => {
    const lines = [...swap(world(helps()), "rig", "fx2", 1, trial("rig", "fx2", 1, "invalid")), trial("rig", "fx2", 4, "pass", { replaces: 1 })];
    const r = run(lines);
    assert.equal(r.label, "Helps");
    assert.deepEqual(r.tasks[1].arms.rig, { pass: 3, valid: 3, invalid: 1 });
  });

  test("G1: at 1 trial per task a rerun replaces an infra-error trial, and a missing rerun leaves the cell empty", () => {
    const specs = Array.from({ length: N }, (_, i) => ({ none: i % 2, rig: 1 }));
    const broken = swap(world(specs, { trials: 1 }), "rig", "fx2", 1, trial("rig", "fx2", 1, "invalid"));
    assert.equal(run(broken).reason, "G1: cell rig/fx2 has 0 of 1 valid trials");
    const r = run([...broken, trial("rig", "fx2", 2, "pass", { replaces: 1 })]);
    assert.equal(r.label, "Helps");
    assert.deepEqual(r.tasks[1].arms.rig, { pass: 1, valid: 1, invalid: 1 });
  });

  test("G1: a partial cell is Invalid: run (missing trials)", () => {
    const r = run(world(helps()).filter((l) => !(l.kind === "trial" && l.task === "fx6" && l.arm === "none" && l.trial === 3)));
    assert.equal(r.label, "Invalid: run (missing trials)");
    assert.match(r.reason ?? "", /^G1: cell none\/fx6 has 2 of 3 valid trials/);
  });

  test("G1: a missing cell is Invalid: run (missing trials)", () => {
    const r = run(world(helps()).filter((l) => !(l.kind === "trial" && l.task === `fx${N}` && l.arm === "none")));
    assert.match(r.reason ?? "", new RegExp(`^G1: cell none/fx${N} has 0 of 3 valid trials`));
  });

  test("G1: a trial that echoed an unrequested model is Invalid: run (model-mismatch)", () => {
    const r = run([...world(helps()), trial("rig", "fx1", 3, "pass", { model: "tencent/other" })]);
    assert.equal(r.label, "Invalid: run (model-mismatch)");
    assert.match(r.reason ?? "", /unrequested model \(tencent\/other\)/);
  });

  test("G2: a task without a grader-check is Invalid: grader", () => {
    const r = run(world(helps()).filter((l) => !(l.kind === "grader-check" && l.task === "fx3")));
    assert.equal(r.label, "Invalid: grader");
    assert.match(r.reason ?? "", /^G2: task fx3 has no grader-check for its grader before the prereg/);
  });

  test("G2: a failed check before the prereg blocks, even with a later passing check", () => {
    const failing = beforePrereg(world(helps()), graderCheck("fx4", false), graderCheck("fx4", true));
    assert.match(run(failing).reason ?? "", /^G2: the grader of fx4 failed a check before the prereg/);
    assert.match(run([...failing, graderCheck("fx4", true)]).reason ?? "", /^G2: the grader of fx4 failed a check before the prereg/);
  });

  test("G2: a grader-check after the prereg does not count", () => {
    const r = run([...world(helps()).filter((l) => !(l.kind === "grader-check" && l.task === "fx3")), graderCheck("fx3")]);
    assert.match(r.reason ?? "", /^G2: task fx3 has no grader-check/);
  });

  test("G3 task rule: 3 or more calibration trials that all pass or all fail exclude the task", () => {
    const lines = recalibrate(recalibrate(world(helps(N + 2)), `fx${N + 1}`, calibration(`fx${N + 1}`, 10, 10, "ceiling")), `fx${N + 2}`, calibration(`fx${N + 2}`, 0, 3, "floor"));
    const r = run(lines);
    assert.equal(r.label, "Helps");
    assert.deepEqual(r.gates.uninformative, [{ task: `fx${N + 1}`, status: "ceiling" }, { task: `fx${N + 2}`, status: "floor" }]);
    assert.equal(r.primary?.tasks, N);
  });

  test("G3 task rule needs at least 3 calibration trials: 2 of 2, none at all, and 9 of 10 stay in", () => {
    const lines = recalibrate(recalibrate(world(helps(N)), "fx1", calibration("fx1", 2, 2, "screen")), "fx2", calibration("fx2", 9, 10, "ceiling"));
    const r = run(lines.filter((l) => !(l.kind === "calibration" && l.task === "fx3")));
    assert.deepEqual(r.gates.uninformative, []);
    assert.equal(r.primary?.tasks, N);
    assert.deepEqual(r.tasks.slice(0, 3).map((t) => t.calibration), [{ k: 2, n: 2 }, { k: 9, n: 10 }, null]);
  });

  test("G3 task rule sums every calibration line of the task before the prereg", () => {
    const screens = [calibration("fx1", 2, 2, "screen"), calibration("fx1", 1, 1, "screen")];
    assert.deepEqual(run(recalibrate(world(helps(N + 1)), "fx1", ...screens)).gates.uninformative, [{ task: "fx1", status: "ceiling" }]);
    const later = recalibrate(world(helps(N)), "fx1", calibration("fx1", 3, 3, "ceiling"), calibration("fx1", 0, 1, "screen"));
    assert.deepEqual(run(later).gates.uninformative, []);
  });

  test("G3: a calibration after the prereg does not count", () => {
    const r = run([...world(helps()), calibration("fx1", 0, 10, "floor")]);
    assert.equal(r.label, "Helps");
    assert.deepEqual(r.gates.uninformative, []);
  });

  test(`G3: fewer than ${N} informative tasks is Inconclusive: too few`, () => {
    const r = run(recalibrate(world(helps()), "fx1", calibration("fx1", 0, 10, "floor")));
    assert.equal(r.label, "Inconclusive: too few informative tasks");
    assert.equal(r.reason, `G3: ${N - 1} informative tasks, at least ${N} needed`);
    assert.equal(r.primary, null);
  });

  test("G3: the task floor depends on trials_per_task and is 20 at 1 and at 3 trials", () => {
    assert.deepEqual([minInformativeTasks(1), minInformativeTasks(3), minInformativeTasks(10)], [20, 20, 20]);
    const one = (n: number) => Array.from({ length: n }, (_, i) => ({ none: i % 2, rig: 1 }));
    assert.equal(run(world(one(19), { trials: 1 })).label, "Inconclusive: too few informative tasks");
    assert.equal(run(world(one(20), { trials: 1 })).label, "Helps");
  });

  test("G3 pool rule: a none-arm pass rate of the run below 0.2 or above 0.8 is Uninformative, both ends inclusive", () => {
    const pool = (nonePasses: number) => Array.from({ length: 20 }, (_, i) => ({ none: i < nonePasses ? 1 : 0, rig: 1 }));
    assert.equal(run(world(pool(3), { trials: 1 })).label, "Uninformative: pool floor");
    assert.equal(run(world(pool(3), { trials: 1 })).reason, "G3: the none-arm pass rate 3/20 over the informative tasks is below 0.2");
    assert.equal(run(world(pool(4), { trials: 1 })).gates.G3.length, 0);
    assert.equal(run(world(pool(16), { trials: 1 })).gates.G3.length, 0);
    assert.equal(run(world(pool(17), { trials: 1 })).label, "Uninformative: pool ceiling");
    assert.equal(run(world(Array.from({ length: N }, () => ({ none: 0, rig: 3 })))).label, "Uninformative: pool floor");
    assert.equal(run(world(Array.from({ length: N }, () => ({ none: 3, rig: 0 })))).label, "Uninformative: pool ceiling");
  });

  test("G3 pool rule counts only the informative tasks", () => {
    const specs = [...Array.from({ length: N }, () => ({ none: 2, rig: 3 })), ...Array.from({ length: N }, () => ({ none: 3, rig: 3 }))];
    assert.equal(run(world(specs)).label, "Uninformative: pool ceiling");
    let lines = world(specs);
    for (let i = N + 1; i <= 2 * N; i++) lines = recalibrate(lines, `fx${i}`, calibration(`fx${i}`, 3, 3, "ceiling"));
    assert.equal(run(lines).label, "Helps");
  });

  test("G3: too few informative tasks outranks the pool rule", () => {
    const r = run(world(Array.from({ length: N - 1 }, () => ({ none: 0, rig: 3 }))));
    assert.equal(r.label, "Inconclusive: too few informative tasks");
    assert.match(r.gates.G3[1], /below 0\.2$/);
  });

  test("G4: a correct verdict on a failed trial is Invalid: grader naming the trial", () => {
    const r = run([...world(helps()), audit("fx7", "none", 2, "correct")]);
    assert.equal(r.label, "Invalid: grader");
    assert.match(r.reason ?? "", /^G4: .*none\/fx7#2/);
  });

  test("G4: incorrect and unknown verdicts, and a correct verdict on a pass, do not block", () => {
    const r = run([...world(helps()), audit("fx7", "none", 2, "incorrect"), audit("fx7", "none", 3, "unknown"), audit("fx7", "rig", 1, "correct")]);
    assert.equal(r.label, "Helps");
  });

  test("G4: a run with fewer than 10 audited failed trials is Invalid: grader (not audited)", () => {
    const r = run(world(helps()).filter((l) => !(l.kind === "audit" && l.task === "fx1" && l.trial === 2)));
    assert.equal(r.label, "Invalid: grader (not audited)");
    assert.equal(r.reason, `G4: 9 of ${2 * N} failed trials audited, 10 needed`);
  });

  test("G4: with fewer than 10 failed trials every one needs an audit, and audits of passes do not count", () => {
    const specs = Array.from({ length: N }, (_, i) => (i < 3 ? { none: 2, rig: 3 } : { none: 3, rig: 3 }));
    assert.equal(run(world(specs)).gates.G4.length, 0);
    const short = [...world(specs).filter((l) => !(l.kind === "audit" && l.task === "fx3")), audit("fx3", "rig", 1, "incorrect")];
    assert.equal(run(short).reason, "G4: 2 of 3 failed trials audited, 3 needed");
  });

  test("the first failing gate names the label: G1 before G2 before G4 before G3", () => {
    const g4 = audit("fx7", "none", 2, "correct");
    const withG3 = (lines: LedgerLine[]) => recalibrate(lines, "fx1", calibration("fx1", 0, 10, "floor"));
    const noG2 = (lines: LedgerLine[]) => lines.filter((l) => !(l.kind === "grader-check" && l.task === "fx3"));
    const g1 = (lines: LedgerLine[]) => swap(lines, "rig", "fx6", 1, trial("rig", "fx6", 1, "invalid", { invalid_reason: "grader-read" }));
    assert.equal(run(g1(noG2(withG3([...world(helps()), g4])))).label, "Invalid: run (grader-read)");
    assert.match(run(noG2(withG3([...world(helps()), g4]))).reason ?? "", /^G2/);
    assert.match(run(withG3([...world(helps()), g4])).reason ?? "", /^G4/);
    assert.equal(run(withG3([...world(helps()), g4])).label, "Invalid: grader");
    assert.match(run(withG3(world(helps()))).reason ?? "", /^G3/);
  });
});

describe("decision rule", () => {
  test("rig ahead on every task is Helps, with every task discordant for rig", () => {
    const r = run(world(helps()));
    assert.ok(Math.abs((r.primary?.mean ?? 0) - 200 / 3) < 1e-9);
    assert.equal(r.primary?.lower, r.primary?.mean);
    assert.deepEqual([r.primary?.rig_ahead, r.primary?.rig_behind], [N, 0]);
  });

  test("at 1 trial per task each task differs by -100, 0 or +100, and the comparison counts the discordant tasks", () => {
    const specs = Array.from({ length: N }, (_, i) => [{ none: 0, rig: 1 }, { none: 1, rig: 1 }, { none: 0, rig: 1 }, { none: 1, rig: 0 }][i % 4]);
    const r = run(world(specs, { trials: 1 }));
    assert.equal(r.primary?.mean, ((N / 2 - N / 4) * 100) / N);
    assert.deepEqual([r.primary?.rig_ahead, r.primary?.rig_behind], [N / 2, N / 4]);
    const half = Array.from({ length: N }, (_, i) => ({ none: i % 2, rig: 1 }));
    assert.equal(run(world(half, { trials: 1 })).label, "Helps");
  });

  test("rig behind on every task is Hurts", () => {
    assert.equal(run(world(Array.from({ length: N }, () => ({ none: 2, rig: 0 })))).label, "Hurts");
  });

  test("identical arms over many noisy tasks is No effect", () => {
    const specs = [...Array.from({ length: 10 }, () => ({ none: 1, rig: 2 })), ...Array.from({ length: 10 }, () => ({ none: 2, rig: 1 })), ...same(10)];
    const r = run(world(specs));
    assert.equal(r.label, "No effect");
    assert.ok(r.primary && r.primary.lower >= -15 && r.primary.upper <= 15);
  });

  test(`identical arms over ${N} noisy tasks is Inconclusive with a task estimate above ${N}`, () => {
    const r = run(world(noisy));
    assert.equal(r.label, "Inconclusive");
    assert.ok((r.primary?.tasks_needed ?? 0) > N);
  });

  test("tasksNeeded scales the task count by the squared ratio of half-width to target", () => {
    // half-width 12, target max(4, 15 - 4) = 11, so 20 * (12 / 11)^2 = 23.8, rounded up.
    assert.equal(tasksNeeded({ mean: 4, lower: -8, upper: 16 }, 20, 15), 24);
    assert.equal(tasksNeeded({ mean: 0, lower: -1, upper: 1 }, 20, 15), 21);
  });

  test("Helps and Hurts win over No effect, and the margin is inclusive", () => {
    const at = (lower: number, upper: number) => decide({ mean: (lower + upper) / 2, lower, upper }, 15);
    assert.equal(at(1, 10), "Helps");
    assert.equal(at(-10, -1), "Hurts");
    assert.equal(at(-15, 15), "No effect");
    assert.equal(at(-16, 5), "Inconclusive");
    assert.equal(at(0, 20), "Inconclusive");
  });

  test("the bootstrap is deterministic per seed and stream, and the seed matters", () => {
    const units = [3, -1, 4, 1, -5, 9, 2, -6];
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    assert.deepEqual(bootstrap(units, mean, 7, "s"), bootstrap(units, mean, 7, "s"));
    assert.notDeepEqual(bootstrap(units, mean, 7, "s"), bootstrap(units, mean, 8, "s"));
    assert.notDeepEqual(bootstrap(units, mean, 7, "s"), bootstrap(units, mean, 7, "t"));
  });

  test("the same ledger gives the same result, and the prereg seed moves the interval", () => {
    assert.deepEqual(run(world(noisy)), run(world(noisy)));
    const varied = Array.from({ length: N }, (_, i) => ({ none: (i * 3) % 10, rig: (i * 7 + 3) % 10 }));
    assert.notDeepEqual(run(world(varied, { trials: 10, seed: 1 })).primary, run(world(varied, { trials: 10, seed: 2 })).primary);
  });

  test("a placebo arm gets its own comparison", () => {
    const r = run(world(Array.from({ length: N }, () => ({ none: 1, placebo: 3, rig: 3 })), { arms: ["none", "placebo", "rig"] }));
    assert.equal(r.primary?.verdict, "Helps");
    assert.equal(r.placebo?.verdict, "No effect");
    assert.equal(r.placebo?.mean, 0);
  });

  for (const [trials, measured] of [[1, 0.055], [3, 0.0675]]) {
    test(`with no true effect and trials_per_task ${trials}, Helps or Hurts comes out at most 8 % of the time at the task floor`, () => {
      // Null simulation: rig and none share a task base rate drawn from [0.2, 0.8]. 400 runs at seed 20261129 give the
      // rate in Appendix C of the design.
      let state = 20261129;
      const random = (): number => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const passes = (p: number): number => Array.from({ length: trials }, () => random() < p).filter(Boolean).length;
      const SIMS = 400;
      const tasks = minInformativeTasks(trials);
      let wrong = 0;
      for (let sim = 0; sim < SIMS; sim++) {
        const diffs = Array.from({ length: tasks }, () => {
          const p = 0.2 + 0.6 * random();
          return ((passes(p) - passes(p)) / trials) * 100;
        });
        const verdict = compare(diffs, "none", 15, sim + 1).verdict;
        if (verdict === "Helps" || verdict === "Hurts") wrong++;
      }
      assert.equal(wrong / SIMS, measured);
      assert.ok(wrong / SIMS <= 0.08);
    });
  }
});

describe("secondary metrics", () => {
  const withMetrics = (lines: LedgerLine[]) =>
    lines.map((l) => (l.kind === "trial" ? ({ ...l, metrics: metrics(l.arm === "rig" ? { cost_usd: 0.03, lines_added: 10 } : { cost_usd: 0.01, lines_added: 4 }) } as Trial) : l));

  test("each metric gets a paired mean difference", () => {
    const r = run(withMetrics(world(helps())));
    const lines = r.secondary.find((m) => m.metric === "lines_added");
    assert.equal(lines?.tasks, N);
    assert.equal(lines?.interval?.mean, 6);
  });

  test("a cost ratio with a lower bound above 1.2 costs more", () => {
    const r = run(withMetrics(world(helps())));
    assert.ok(Math.abs((r.cost?.mean ?? 0) - 3) < 1e-9);
    assert.equal(r.cost?.costs_more, true);
    assert.equal(run(world(helps())).cost?.costs_more, false);
  });

  test("the cost ratio is the geometric mean of per-task ratios, and drops a task with a zero cost", () => {
    const r = costRatio([[2, 1], [1, 2], [0.5, 0], [0, 0.5]], 42);
    assert.deepEqual([r?.tasks, r?.dropped], [2, 2]);
    assert.ok(Math.abs((r?.mean ?? 0) - 1) < 1e-12);
    const lines = withMetrics(world(helps())).map((l) => (l.kind === "trial" && l.task === "fx1" && l.arm === "none" ? ({ ...l, metrics: metrics({ cost_usd: 0 }) } as Trial) : l));
    const cost = run(lines).cost;
    assert.deepEqual([cost?.tasks, cost?.dropped], [N - 1, 1]);
    assert.ok(Number.isFinite(cost?.lower));
  });

  test("a cost ratio with every task dropped is NaN and does not cost more", () => {
    const r = costRatio([[0, 1], [1, 0]], 42);
    assert.deepEqual([r?.tasks, r?.dropped, r?.costs_more, Number.isNaN(r?.mean)], [0, 2, false, true]);
    assert.equal(costRatio([], 42), null);
  });

  test("null metrics are skipped, and a metric no task measured has no interval", () => {
    const r = run(world(helps()).map((l) => (l.kind === "trial" ? ({ ...l, metrics: metrics({ complexity_delta: null }) } as Trial) : l)));
    assert.deepEqual(r.secondary.find((m) => m.metric === "complexity_delta"), { metric: "complexity_delta", tasks: 0, interval: null });
  });

  test("upstream_attempts joins the secondary metrics only when trials carry it", () => {
    assert.equal(run(world(helps())).secondary.some((m) => m.metric === "upstream_attempts"), false);
    const lines = world(helps()).map((l) => (l.kind === "trial" ? ({ ...l, metrics: metrics({ upstream_attempts: l.arm === "rig" ? 0 : 2 }) } as Trial) : l));
    assert.equal(run(lines).secondary.find((m) => m.metric === "upstream_attempts")?.interval?.mean, -2);
  });

  test("secondary metrics do not move the primary interval", () => {
    assert.deepEqual(run(world(noisy)).primary, run(withMetrics(world(noisy))).primary);
  });
});

describe("judges", () => {
  const scores = (p: number) => ({ model: "typesafe/jev-1.14", rules: { hype: p }, facts: { offset: p }, pairwise: p });
  const docMetrics = { facts_found: 2, facts_total: 2, wrong_facts: 0, words: 100, words_per_fact: 50, mean_sentence_words: 10, long_sentences: 0, slop_hits: 1 };
  const judged = (lines: LedgerLine[], judges: (t: Trial) => Trial["judges"]): LedgerLine[] =>
    lines.map((l) => (l.kind === "trial" ? ({ ...l, metrics: metrics(docMetrics), judges: judges(l) } as Trial) : l));

  test("changing judge values never changes the result", () => {
    for (const specs of [helps(), noisy]) {
      const lines = world(specs);
      const reference = run(judged(lines, () => undefined));
      const variants: ((t: Trial) => Trial["judges"])[] = [
        (t) => ({ jev: scores(t.arm === "rig" ? 1 : 0) }),
        (t) => ({ jev: scores(t.arm === "rig" ? 0 : 1), basal: scores(0.5) }),
        () => ({ basal: { ...scores(0), model: null, pairwise: null } }),
        (t) => ({ jev: scores((t.trial * 7 + t.task.length) % 10 / 10), basal: scores(t.trial % 2) }),
      ];
      for (const variant of variants) assert.deepEqual(run(judged(lines, variant)), reference);
    }
  });

  test("doc metrics join the secondary metrics only when trials carry them", () => {
    const lines = world(helps());
    assert.equal(run(lines).secondary.some((m) => m.metric === "words"), false);
    assert.equal(run(judged(lines, () => undefined)).secondary.find((m) => m.metric === "words")?.tasks, N);
  });
});
