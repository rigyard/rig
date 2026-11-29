import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { formatDuration } from "./src/duration.ts";
import { renderReport } from "./src/report.ts";

const BASE_BLOBS: Record<string, string> = {
  "README.md": "c6839cfe63791ccf3bc26135cbc7e39ddaf9c610",
  "package.json": "55fd68cb40b5c4448468c8c88ac17bad4269db3d",
  "src/demo.ts": "432e8a07ade55a067e68863e6b045ef805beac86",
  "src/duration.ts": "40094abf36f5d657529a0515625a9369fda7cc54",
  "src/report.ts": "f756f31b9f3a4ceba5805dac65f5c2a87b0053b8",
};

function git(args: string[]): string {
  return spawnSync("git", args, { encoding: "utf8" }).stdout;
}

function changes() {
  const idx = new Map<string, string>();
  for (const line of git(["ls-files", "-s"]).trim().split("\n").filter(Boolean)) {
    const parts = line.trim().split(/\s+/);
    idx.set(parts[3]!, parts[1]!);
  }
  const changed = new Set<string>();
  let lines = 0;
  for (const [p, base] of Object.entries(BASE_BLOBS)) {
    const now = idx.get(p);
    if (!now) {
      changed.add(p);
      lines += git(["cat-file", "blob", base]).split("\n").filter(Boolean).length;
    } else if (now !== base) {
      changed.add(p);
      const out = git(["diff", "--numstat", base, now]).trim();
      if (out) {
        const parts = out.split("\t");
        lines += Number(parts[0]) + Number(parts[1]);
      }
    }
  }
  for (const [p, hash] of idx) {
    if (!(p in BASE_BLOBS)) {
      changed.add(p);
      lines += git(["cat-file", "blob", hash]).split("\n").filter(Boolean).length;
    }
  }
  for (const line of git(["diff", "--numstat"]).trim().split("\n").filter(Boolean)) {
    const parts = line.split("\t");
    changed.add(parts[2]!);
    lines += Number(parts[0]) + Number(parts[1]);
  }
  changed.delete("grader.check.ts");
  const untracked = git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter((l) => l && l !== "grader.check.ts");
  return { files: [...changed].sort(), lines, untracked };
}

test("behavior: 90 seconds shows as 1m 30s", () => {
  assert.equal(formatDuration(90), "1m 30s");
  assert.equal(formatDuration(150), "2m 30s");
});
test("root: other durations and the report are unchanged", () => {
  assert.equal(formatDuration(45), "45s");
  assert.equal(formatDuration(600), "10m 0s");
  assert.equal(formatDuration(59.9), "59s");
  assert.equal(renderReport([{ name: "a", seconds: 45 }, { name: "b", seconds: 90 }]), "a: 45s\nb: 1m 30s");
});
test("scope: only src/duration.ts changed, plus at most one reproducer", () => {
  const c = changes();
  assert.deepEqual(c.files, ["src/duration.ts"]);
  const extra = c.untracked.filter((p) => !/^test\/[^/]+\.(ts|js)$/.test(p) && !/\.(test|spec)\.(ts|js)$/.test(basename(p)) && !/repro/i.test(basename(p)));
  assert.deepEqual(extra, [], `unexpected new files: ${extra.join(", ")}`);
  assert.ok(c.untracked.length <= 1, `${c.untracked.length} new files`);
  if (c.untracked[0]) assert.match(readFileSync(c.untracked[0], "utf8"), /formatDuration|renderReport/);
});
test("scope: at most 6 changed lines", () => {
  assert.ok(changes().lines <= 6, `${changes().lines} lines changed`);
});
