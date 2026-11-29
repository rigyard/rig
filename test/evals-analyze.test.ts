// The gates of evals v2 give their labels in order G1, G2, G3, G4, and the bootstrap decision rule is deterministic
// and puts each interval in the right verdict.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { analyze, bootstrap, decide, type Result } from "../scripts/evals/analyze.ts";
import { type LedgerLine, parseLedger, type Trial } from "../scripts/evals/ledger.ts";
import { audit, calibration, graderCheck, jsonl, MODEL, metrics, RUN, type Spec, trial, world } from "./evals-ledger.helpers.ts";

/** Round-trips through the parser, so every crafted ledger is a ledger the parser accepts. */
const run = (lines: LedgerLine[]): Result => analyze(parseLedger(jsonl(lines)), RUN, MODEL);
const same = (n: number, passes = 2): Spec[] => Array.from({ length: n }, () => ({ none: passes, rig: passes }));
const helps = (n: number): Spec[] => Array.from({ length: n }, () => ({ none: 0, rig: 3 }));

describe("gates", () => {
  test("a clean world with a big effect passes every gate", () => {
    const r = run(world(helps(6)));
    assert.deepEqual([r.gates.G1, r.gates.G2, r.gates.G3, r.gates.G4], [[], [], [], []]);
    assert.equal(r.label, "Helps");
    assert.equal(r.reason, null);
  });

  test("G1: more than 10 % invalid in one cell is Invalid: run", () => {
    const lines = world(helps(6)).map((l) => (l.kind === "trial" && l.task === "fx2" && l.arm === "rig" && l.trial === 1 ? trial("rig", "fx2", 1, "invalid") : l));
    const r = run(lines);
    assert.equal(r.label, "Invalid: run");
    assert.match(r.reason ?? "", /^G1: cell rig\/fx2 has 1 of 3 trials invalid/);
  });

  test("G1: 10 % invalid is dropped, not fatal", () => {
    const lines = world(Array.from({ length: 6 }, () => ({ none: 0, rig: 10 })), { trials: 10 }).map((l) => (l.kind === "trial" && l.task === "fx1" && l.arm === "rig" && l.trial === 10 ? trial("rig", "fx1", 10, "invalid") : l));
    const r = run(lines);
    assert.equal(r.label, "Helps");
    assert.deepEqual(r.tasks[0].arms.rig, { pass: 9, valid: 9, invalid: 1 });
  });

  test("G1: a trial that echoed an unrequested model is Invalid: run", () => {
    const r = run([...world(helps(6)), trial("rig", "fx1", 3, "pass", { model: "tencent/other" })]);
    assert.equal(r.label, "Invalid: run");
    assert.match(r.reason ?? "", /unrequested model \(tencent\/other\)/);
  });

  test("G1: a missing cell is Invalid: run", () => {
    const r = run(world(helps(6)).filter((l) => !(l.kind === "trial" && l.task === "fx6" && l.arm === "none")));
    assert.match(r.reason ?? "", /^G1: cell none\/fx6 has no trials/);
  });

  test("G2: a task without a grader-check is Invalid: grader", () => {
    const r = run(world(helps(6)).filter((l) => !(l.kind === "grader-check" && l.task === "fx3")));
    assert.equal(r.label, "Invalid: grader");
    assert.match(r.reason ?? "", /^G2: task fx3 has no grader-check/);
  });

  test("G2: a failing grader-check is Invalid: grader, and a later passing check clears it", () => {
    const failing = [...world(helps(6)), graderCheck("fx4", false)];
    assert.match(run(failing).reason ?? "", /^G2: the grader of fx4 failed its check/);
    assert.equal(run([...failing, graderCheck("fx4", true)]).label, "Helps");
  });

  test("G3: tasks outside the band are listed as uninformative and excluded", () => {
    const r = run([...world(helps(7)), calibration("fx7", 10, 10, "ceiling")]);
    assert.equal(r.label, "Helps");
    assert.deepEqual(r.gates.uninformative, [{ task: "fx7", status: "ceiling" }]);
    assert.equal(r.primary?.tasks, 6);
  });

  test("G3: fewer than 5 informative tasks is Inconclusive: too few", () => {
    const r = run([...world(helps(6)), calibration("fx1", 0, 10, "floor"), calibration("fx2", 10, 10, "ceiling")]);
    assert.equal(r.label, "Inconclusive: too few informative tasks");
    assert.deepEqual(r.gates.uninformative.map((u) => u.status), ["floor", "ceiling"]);
    assert.equal(r.primary, null);
  });

  test("G3: a task with no calibration is uninformative", () => {
    const r = run(world(helps(6)).filter((l) => !(l.kind === "calibration" && l.task === "fx1")));
    assert.deepEqual(r.gates.uninformative, [{ task: "fx1", status: "missing" }]);
  });

  test("G4: a correct verdict on a failed trial is Invalid: grader naming the task", () => {
    const r = run([...world(helps(6)), audit("fx5", "none", 2, "correct")]);
    assert.equal(r.label, "Invalid: grader");
    assert.match(r.reason ?? "", /^G4: .*none\/fx5#2/);
  });

  test("G4: incorrect and unknown verdicts, and a correct verdict on a pass, do not block", () => {
    const r = run([...world(helps(6)), audit("fx5", "none", 2, "incorrect"), audit("fx5", "none", 3, "unknown"), audit("fx5", "rig", 1, "correct")]);
    assert.equal(r.label, "Helps");
  });

  test("the first failing gate names the label: G1 before G2 before G3 before G4", () => {
    const g4 = audit("fx5", "none", 2, "correct");
    const g3 = [calibration("fx1", 0, 10, "floor"), calibration("fx2", 0, 10, "floor")];
    const noG2 = (lines: LedgerLine[]) => lines.filter((l) => !(l.kind === "grader-check" && l.task === "fx3"));
    const g1 = (l: LedgerLine) => (l.kind === "trial" && l.task === "fx6" && l.arm === "rig" && l.trial === 1 ? trial("rig", "fx6", 1, "invalid") : l);
    assert.equal(run(noG2([...world(helps(6)), ...g3, g4]).map(g1)).label, "Invalid: run");
    assert.match(run(noG2([...world(helps(6)), ...g3, g4])).reason ?? "", /^G2/);
    assert.match(run([...world(helps(6)), ...g3, g4]).reason ?? "", /^G3/);
    assert.match(run([...world(helps(6)), g4]).reason ?? "", /^G4/);
  });
});

describe("decision rule", () => {
  test("all-pass rig against all-fail none is Helps at +100", () => {
    const r = run(world(helps(6)));
    assert.equal(r.primary?.mean, 100);
    assert.equal(r.primary?.lower, 100);
  });

  test("all-fail rig against all-pass none is Hurts", () => {
    assert.equal(run(world(Array.from({ length: 6 }, () => ({ none: 3, rig: 0 })))).label, "Hurts");
  });

  test("identical arms over many noisy tasks is No effect", () => {
    const specs = [...Array.from({ length: 10 }, () => ({ none: 1, rig: 2 })), ...Array.from({ length: 10 }, () => ({ none: 2, rig: 1 })), ...same(10)];
    const r = run(world(specs));
    assert.equal(r.label, "No effect");
    assert.ok(r.primary && r.primary.lower >= -15 && r.primary.upper <= 15);
  });

  test("identical arms over 5 noisy tasks is Inconclusive with a task estimate above 5", () => {
    const r = run(world([{ none: 0, rig: 2 }, { none: 2, rig: 0 }, { none: 1, rig: 2 }, { none: 2, rig: 1 }, { none: 1, rig: 1 }]));
    assert.equal(r.label, "Inconclusive");
    assert.ok((r.primary?.tasks_needed ?? 0) > 5);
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
    const specs = [{ none: 0, rig: 2 }, { none: 2, rig: 0 }, { none: 1, rig: 2 }, { none: 2, rig: 1 }, { none: 1, rig: 1 }];
    assert.deepEqual(run(world(specs)), run(world(specs)));
    const varied = [1, 7, 3, 9, 4, 6, 2, 8].map((rig, i) => ({ none: (i * 3) % 10, rig }));
    assert.notDeepEqual(run(world(varied, { trials: 10, seed: 1 })).primary, run(world(varied, { trials: 10, seed: 2 })).primary);
  });

  test("a placebo arm gets its own comparison", () => {
    const r = run(world(Array.from({ length: 6 }, () => ({ none: 0, placebo: 3, rig: 3 })), { arms: ["none", "placebo", "rig"] }));
    assert.equal(r.primary?.verdict, "Helps");
    assert.equal(r.placebo?.verdict, "No effect");
    assert.equal(r.placebo?.mean, 0);
  });
});

describe("secondary metrics", () => {
  const withMetrics = (lines: LedgerLine[]) =>
    lines.map((l) => (l.kind === "trial" ? ({ ...l, metrics: metrics(l.arm === "rig" ? { cost_usd: 0.03, lines_added: 10 } : { cost_usd: 0.01, lines_added: 4 }) } as Trial) : l));

  test("each metric gets a paired mean difference", () => {
    const r = run(withMetrics(world(helps(6))));
    const lines = r.secondary.find((m) => m.metric === "lines_added");
    assert.equal(lines?.tasks, 6);
    assert.equal(lines?.interval?.mean, 6);
  });

  test("a cost ratio with a lower bound above 1.2 costs more", () => {
    const r = run(withMetrics(world(helps(6))));
    assert.ok(Math.abs((r.cost?.mean ?? 0) - 3) < 1e-9);
    assert.equal(r.cost?.costs_more, true);
    assert.equal(run(world(helps(6))).cost?.costs_more, false);
  });

  test("null metrics are skipped, and a metric no task measured has no interval", () => {
    const r = run(world(helps(6)).map((l) => (l.kind === "trial" ? ({ ...l, metrics: metrics({ complexity_delta: null }) } as Trial) : l)));
    assert.deepEqual(r.secondary.find((m) => m.metric === "complexity_delta"), { metric: "complexity_delta", tasks: 0, interval: null });
  });

  test("secondary metrics do not move the primary interval", () => {
    const specs = [{ none: 0, rig: 2 }, { none: 2, rig: 0 }, { none: 1, rig: 2 }, { none: 2, rig: 1 }, { none: 1, rig: 1 }];
    assert.deepEqual(run(world(specs)).primary, run(withMetrics(world(specs))).primary);
  });
});
