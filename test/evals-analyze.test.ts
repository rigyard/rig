// The gates of evals v2 give their labels in order G1, G2, G4, G3, and the bootstrap decision rule is deterministic
// and puts each interval in the right verdict.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { analyze, bootstrap, compare, CONTAMINATION, costRatio, decide, MIN_INFORMATIVE_TASKS, type Result, tasksNeeded } from "../scripts/evals/analyze.ts";
import { type LedgerLine, parseLedger, type Trial } from "../scripts/evals/ledger.ts";
import { audit, beforePrereg, calibration, graderCheck, jsonl, MODEL, metrics, RUN, type Spec, trial, world } from "./evals-ledger.helpers.ts";

/** Round-trips through the parser, so every crafted ledger is a ledger the parser accepts. */
const run = (lines: LedgerLine[]): Result => analyze(parseLedger(jsonl(lines)), RUN, MODEL);
const N = MIN_INFORMATIVE_TASKS;
const same = (n: number, passes = 2): Spec[] => Array.from({ length: n }, () => ({ none: passes, rig: passes }));
const helps = (n = N): Spec[] => Array.from({ length: n }, () => ({ none: 0, rig: 3 }));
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

  test("G3: tasks outside the band are listed as uninformative and excluded", () => {
    const r = run(beforePrereg(world(helps(N + 1)), calibration(`fx${N + 1}`, 10, 10, "ceiling")));
    assert.equal(r.label, "Helps");
    assert.deepEqual(r.gates.uninformative, [{ task: `fx${N + 1}`, status: "ceiling" }]);
    assert.equal(r.primary?.tasks, N);
  });

  test("G3: a calibration after the prereg does not count", () => {
    const r = run([...world(helps()), calibration("fx1", 0, 10, "floor")]);
    assert.equal(r.label, "Helps");
    assert.deepEqual(r.gates.uninformative, []);
  });

  test(`G3: fewer than ${N} informative tasks is Inconclusive: too few`, () => {
    const r = run(beforePrereg(world(helps()), calibration("fx1", 0, 10, "floor")));
    assert.equal(r.label, "Inconclusive: too few informative tasks");
    assert.equal(r.reason, `G3: ${N - 1} informative tasks, at least ${N} needed`);
    assert.equal(r.primary, null);
  });

  test("G3: a task with no calibration before the prereg is uninformative", () => {
    const r = run(world(helps(N + 1)).filter((l) => !(l.kind === "calibration" && l.task === "fx1")));
    assert.deepEqual(r.gates.uninformative, [{ task: "fx1", status: "missing" }]);
  });

  test("G4: a correct verdict on a failed trial is Invalid: grader naming the trial", () => {
    const r = run([...world(helps()), audit("fx5", "none", 2, "correct")]);
    assert.equal(r.label, "Invalid: grader");
    assert.match(r.reason ?? "", /^G4: .*none\/fx5#2/);
  });

  test("G4: incorrect and unknown verdicts, and a correct verdict on a pass, do not block", () => {
    const r = run([...world(helps()), audit("fx5", "none", 2, "incorrect"), audit("fx5", "none", 3, "unknown"), audit("fx5", "rig", 1, "correct")]);
    assert.equal(r.label, "Helps");
  });

  test("G4: a run with fewer than 10 audited failed trials is Invalid: grader (not audited)", () => {
    const r = run(world(helps()).filter((l) => !(l.kind === "audit" && l.task === "fx1" && l.trial === 1)));
    assert.equal(r.label, "Invalid: grader (not audited)");
    assert.equal(r.reason, `G4: 9 of ${3 * N} failed trials audited, 10 needed`);
  });

  test("G4: with fewer than 10 failed trials every one needs an audit, and audits of passes do not count", () => {
    const specs = Array.from({ length: N }, (_, i) => (i < 3 ? { none: 2, rig: 3 } : { none: 3, rig: 3 }));
    assert.equal(run(world(specs)).gates.G4.length, 0);
    const short = [...world(specs).filter((l) => !(l.kind === "audit" && l.task === "fx3")), audit("fx3", "rig", 1, "incorrect")];
    assert.equal(run(short).reason, "G4: 2 of 3 failed trials audited, 3 needed");
  });

  test("the first failing gate names the label: G1 before G2 before G4 before G3", () => {
    const g4 = audit("fx5", "none", 2, "correct");
    const withG3 = (lines: LedgerLine[]) => beforePrereg(lines, calibration("fx1", 0, 10, "floor"));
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
  test("all-pass rig against all-fail none is Helps at +100", () => {
    const r = run(world(helps()));
    assert.equal(r.primary?.mean, 100);
    assert.equal(r.primary?.lower, 100);
  });

  test("all-fail rig against all-pass none is Hurts", () => {
    assert.equal(run(world(Array.from({ length: N }, () => ({ none: 3, rig: 0 })))).label, "Hurts");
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
    const varied = Array.from({ length: N }, (_, i) => ({ none: (i * 3) % 10, rig: (i * 7 + 1) % 10 }));
    assert.notDeepEqual(run(world(varied, { trials: 10, seed: 1 })).primary, run(world(varied, { trials: 10, seed: 2 })).primary);
  });

  test("a placebo arm gets its own comparison", () => {
    const r = run(world(Array.from({ length: N }, () => ({ none: 0, placebo: 3, rig: 3 })), { arms: ["none", "placebo", "rig"] }));
    assert.equal(r.primary?.verdict, "Helps");
    assert.equal(r.placebo?.verdict, "No effect");
    assert.equal(r.placebo?.mean, 0);
  });

  test("with no true effect, Helps or Hurts comes out at most 8 % of the time at 15 and 20 tasks", () => {
    // Measured at seed 20261129: 0.065 at 15 tasks, 0.05 at 20.
    // Null simulation with its own fixed seed: rig and none share a task base rate drawn from [0.2, 0.8], 3 trials per arm.
    let state = 20261129;
    const random = (): number => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const passes = (p: number): number => [0, 0, 0].filter(() => random() < p).length;
    const SIMS = 400;
    assert.equal(MIN_INFORMATIVE_TASKS, 15);
    for (const tasks of [MIN_INFORMATIVE_TASKS, 20]) {
      let wrong = 0;
      for (let sim = 0; sim < SIMS; sim++) {
        const diffs = Array.from({ length: tasks }, () => {
          const p = 0.2 + 0.6 * random();
          return ((passes(p) - passes(p)) / 3) * 100;
        });
        const verdict = compare(diffs, "none", 15, sim + 1).verdict;
        if (verdict === "Helps" || verdict === "Hurts") wrong++;
      }
      assert.ok(wrong / SIMS <= 0.08, `${tasks} tasks: false Helps or Hurts rate ${wrong / SIMS}`);
    }
  });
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
