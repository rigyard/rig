// The evals v2 report comes from the ledger alone, and the same ledger always renders the same bytes.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { minInformativeTasks } from "../scripts/evals/analyze.ts";
import { parseLedger, type Trial } from "../scripts/evals/ledger.ts";
import { main, renderReport } from "../scripts/evals/report.ts";
import { audit, jsonl, metrics, prereg, world } from "./evals-ledger.helpers.ts";

const N = minInformativeTasks(3);
const helps = Array.from({ length: N }, () => ({ none: 1, placebo: 1, rig: 3 }));
const ledger = (): string =>
  jsonl([...world(helps, { arms: ["none", "placebo", "rig"] }), prereg({ run: "2026-11-29-other", tasks: ["fx1"] }), { ...audit("fx1", "none", 1, "unknown"), reviewer: "second" }]);

describe("report", () => {
  const report = renderReport(parseLedger(ledger()));

  test("has one table row per run and model, with the label from the analysis", () => {
    const rows = report.split("\n").filter((l) => l.startsWith("| 2026-"));
    assert.equal(rows.length, 2);
    assert.match(rows[0], new RegExp(`^\\| 2026-11-29-sample \\| omp/tencent/hy4-flash@default \\| Helps \\| ${N} \\| \\+66\\.7 \\[\\+66\\.7, \\+66\\.7\\] \\| G1 ok, G2 ok, G4 ok, G3 ok \\| 1\\.00 `));
    assert.match(rows[1], /^\| 2026-11-29-other \| .* \| Invalid: run \(missing trials\) \| 1 \| - \| G1 fail, G2 ok, G4 ok, G3 fail/);
  });

  test("has a lettered appendix per row with per-task tables and secondary metrics", () => {
    assert.match(report, /^### A\. 2026-11-29-sample, omp\/tencent\/hy4-flash@default$/m);
    assert.match(report, /^### B\. 2026-11-29-other, /m);
    assert.match(report, /^\| fx1 \| 5\/10 \| 1\/3 \(0\) \| 1\/3 \(0\) \| 3\/3 \(0\) \| \+66\.7 \|$/m);
    assert.match(report, new RegExp(`^\\| rig - placebo \\| ${N} \\| \\+66\\.7 \\[\\+66\\.7, \\+66\\.7\\] \\| ${N} / 0 \\| Helps \\| - \\|$`, "m"));
    assert.match(report, new RegExp(`^\\| lines_added \\| ${N} \\| 0\\.000 \\[0\\.000, 0\\.000\\] \\|$`, "m"));
    assert.match(report, /^- G1: cell none\/fx1 has 0 of 3 valid trials$/m);
  });

  test("names the default ledger path in its header", () => assert.match(report, /from `evals\/ledger\.jsonl`\./));

  test("prints a cost ratio with no usable task as n/a and names the dropped tasks", () => {
    const zero = world(helps, { arms: ["none", "placebo", "rig"] }).map((l) => (l.kind === "trial" ? ({ ...l, metrics: metrics({ cost_usd: 0 }) } as Trial) : l));
    const row = renderReport(zero).split("\n").find((l) => l.startsWith("| 2026-11-29-sample")) ?? "";
    assert.match(row, new RegExp(`\\| n/a \\[n/a, n/a\\], ${N} tasks dropped \\(zero cost\\) \\|$`));
  });

  test("prints no documentation table for a run without doc metrics or judges", () => assert.doesNotMatch(report, /Jev/));

  test("prints Jev and basal in separate columns, - when absent, and says when vale did not run", () => {
    const doc = { facts_found: 1, facts_total: 1, wrong_facts: 0, words: 50, words_per_fact: 50, mean_sentence_words: 10, long_sentences: 0, slop_hits: 2 };
    const scores = (p: number | null) => ({ model: "typesafe/jev-1.14", rules: {}, facts: {}, pairwise: p });
    const lines = world(helps).map((l) => {
      if (l.kind !== "trial") return l;
      const judges = l.task === "fx1" && l.arm === "rig" ? { jev: scores(l.trial === 1 ? 0.9 : 0.6), basal: scores(null) } : l.task === "fx2" && l.arm === "rig" ? { basal: scores(0.25) } : undefined;
      return { ...l, metrics: metrics({ ...doc, slop_hits: l.task === "fx3" ? null : 2 }), ...(judges ? { judges } : {}) } as Trial;
    });
    const text = renderReport(parseLedger(jsonl(lines)));
    assert.match(text, /^\| Task \| Jev: P\(rig doc better\) \| basal: P\(rig doc better\) \|$/m);
    assert.match(text, /^\| fx1 \| 0\.70 \| - \|$/m);
    assert.match(text, /^\| fx2 \| - \| 0\.25 \|$/m);
    assert.match(text, /^\| fx3 \| - \| - \|$/m);
    assert.match(text, /^slop_hits is not measured on 6 of \d+ documentation trials: vale did not run\.$/m);
    assert.match(text, /^\| words \| \d+ \| /m);
  });

  test("renders the same text twice", () => assert.equal(renderReport(parseLedger(ledger())), report));

  test("an empty ledger renders a stub", () => assert.match(renderReport([]), /holds no preregistered run\.\n$/));

  test("main writes to stdout without --out, to the file with it, and names the ledger path as given", () => {
    const dir = mkdtempSync(join(tmpdir(), "report-"));
    const path = join(dir, "ledger.jsonl");
    writeFileSync(path, ledger());
    let printed = "";
    main(["--ledger", path], (text) => {
      printed += text;
    });
    assert.equal(printed, renderReport(parseLedger(ledger()), path));
    main(["--ledger", path, "--out", join(dir, "REPORT.md")], () => assert.fail("printed with --out"));
    const first = readFileSync(join(dir, "REPORT.md"), "utf8");
    main(["--ledger", path, "--out", join(dir, "REPORT.md")]);
    assert.equal(readFileSync(join(dir, "REPORT.md"), "utf8"), first);
    assert.equal(first, printed);
  });
});
