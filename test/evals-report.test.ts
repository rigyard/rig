// The evals v2 report comes from the ledger alone, and the same ledger always renders the same bytes.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { parseLedger } from "../scripts/evals/ledger.ts";
import { main, renderReport } from "../scripts/evals/report.ts";
import { audit, jsonl, prereg, world } from "./evals-ledger.helpers.ts";

const helps = Array.from({ length: 6 }, () => ({ none: 0, placebo: 1, rig: 3 }));
const ledger = (): string =>
  jsonl([...world(helps, { arms: ["none", "placebo", "rig"] }), prereg({ run: "2026-11-29-other", tasks: ["fx1"] }), audit("fx1", "none", 1, "unknown")]);

describe("report", () => {
  const report = renderReport(parseLedger(ledger()));

  test("has one table row per run and model, with the label from the analysis", () => {
    const rows = report.split("\n").filter((l) => l.startsWith("| 2026-"));
    assert.equal(rows.length, 2);
    assert.match(rows[0], /^\| 2026-11-29-sample \| omp\/tencent\/hy4-flash@default \| Helps \| 6 \| \+100\.0 \[\+100\.0, \+100\.0\] \| G1 ok, G2 ok, G3 ok, G4 ok \| 1\.00 /);
    assert.match(rows[1], /^\| 2026-11-29-other \| .* \| Invalid: run \| 1 \| - \| G1 fail, G2 ok, G3 fail, G4 ok/);
  });

  test("has a lettered appendix per row with per-task tables and secondary metrics", () => {
    assert.match(report, /^### A\. 2026-11-29-sample, omp\/tencent\/hy4-flash@default$/m);
    assert.match(report, /^### B\. 2026-11-29-other, /m);
    assert.match(report, /^\| fx1 \| ok \| 0\/3 \(0\) \| 1\/3 \(0\) \| 3\/3 \(0\) \| \+100\.0 \|$/m);
    assert.match(report, /^\| rig - placebo \| 6 \| \+66\.7 \[\+66\.7, \+66\.7\] \| Helps \| - \|$/m);
    assert.match(report, /^\| lines_added \| 6 \| 0\.000 \[0\.000, 0\.000\] \|$/m);
    assert.match(report, /^- G1: cell none\/fx1 has no trials$/m);
  });

  test("renders the same text twice", () => assert.equal(renderReport(parseLedger(ledger())), report));

  test("an empty ledger renders a stub", () => assert.match(renderReport([]), /holds no preregistered run\.\n$/));

  test("main writes identical bytes on a second run", () => {
    const dir = mkdtempSync(join(tmpdir(), "report-"));
    writeFileSync(join(dir, "ledger.jsonl"), ledger());
    const args = ["--ledger", join(dir, "ledger.jsonl"), "--out", join(dir, "REPORT.md")];
    main(args);
    const first = readFileSync(join(dir, "REPORT.md"), "utf8");
    main(args);
    assert.equal(readFileSync(join(dir, "REPORT.md"), "utf8"), first);
    assert.equal(first, report);
  });
});
