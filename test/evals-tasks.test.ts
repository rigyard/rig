// The task registry: fx ids for validated SWE-rebench instances, stable across rebuilds, with no third-party text.

import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseTask } from "../scripts/evals/ledger.ts";
import { buildRegistry, graderHash } from "../scripts/evals/tasks.ts";
import { addInstance, world } from "./evals-run.helpers.ts";

const read = (dir: string, id: string) => parseTask(readFileSync(join(dir, id, "task.json"), "utf8"), id);

test("build-registry numbers validated instances in id order and skips dropped or incomplete ones", () => {
  const { source, cfg, root } = world(["b__lib-2_interface", "a__app-1", "c__tool-3"]);
  addInstance(source, "d__dropped-4", { verdict: "DROP: strict F2P rule" });
  addInstance(source, "e__noprompt-5", { prompt: false });
  const r = buildRegistry(source, cfg.tasksDir);
  assert.deepEqual(r.added, ["fx1 a__app-1", "fx2 b__lib-2_interface", "fx3 c__tool-3"]);
  const fx1 = read(cfg.tasksDir, "fx1");
  assert.deepEqual(fx1, {
    id: "fx1", type: "bug-fix", source: { benchmark: "SWE-rebench", instance: "a__app-1", license: "see repo" }, prompt_file: "prompts/a__app-1.md",
    grader_sha256: graderHash(join(source, "graders", "a__app-1")), gold_files: ["app.py", "old.py"],
  });
  assert.equal(read(cfg.tasksDir, "fx2").type, "implementation");
  assert.equal(read(cfg.tasksDir, "fx2").source.license, "MIT", "the license comes from the README table");
  const all = ["fx1", "fx2", "fx3"].map((id) => readFileSync(join(cfg.tasksDir, id, "task.json"), "utf8")).join("");
  assert.ok(!all.includes(root) && !all.includes("Fix the bug"), "no absolute path and no prompt text");
});

test("a rebuild keeps every existing id, appends new instances, and keeps the file of one no longer validated", () => {
  const { source, cfg } = world(["b__lib-2", "c__tool-3"]);
  buildRegistry(source, cfg.tasksDir);
  addInstance(source, "a__first-0");
  rmSync(join(source, "_private", "c__tool-3", "validation.json"));
  const r = buildRegistry(source, cfg.tasksDir);
  assert.deepEqual(r.added, ["fx3 a__first-0"]);
  assert.deepEqual(r.updated, ["fx1 b__lib-2"]);
  assert.deepEqual(r.stale, ["c__tool-3"]);
  assert.equal(read(cfg.tasksDir, "fx2").source.instance, "c__tool-3");
});

test("the grader hash covers the grader script, the test lists and the hidden tests, not env.sh", () => {
  const { source } = world(["a__app-1"]);
  const dir = join(source, "graders", "a__app-1");
  const before = graderHash(dir);
  writeFileSync(join(dir, "env.sh"), "VENV=elsewhere\n");
  assert.equal(graderHash(dir), before);
  for (const f of ["f2p.txt", "p2p.txt", "grade.sh", "deleted.txt", "rig_grade_plugin.py", "tests/tests/test_app.py"]) {
    const original = readFileSync(join(dir, f));
    writeFileSync(join(dir, f), `${original}\n# changed`);
    assert.notEqual(graderHash(dir), before, f);
    writeFileSync(join(dir, f), original);
  }
  assert.equal(graderHash(dir), before);
});
