// The change-size and slop metrics of the evals on small diffs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { parseLedger } from "../scripts/evals/ledger.ts";
import { diffMetrics, isTestFile, parseDiff } from "../scripts/evals/metrics.ts";
import { jsonl, metrics, prereg, trial } from "./evals-ledger.helpers.ts";

const hasPython = spawnSync("python3", ["--version"]).status === 0;
const fix = (gold: string[] = ["src/calc.py"]) => ({ gold_files: gold, type: "bug-fix" as const });

const BASE: Record<string, string> = {
  "src/calc.py": "def add(a, b):\n    return a + b\n\n\ndef sub(a, b):\n    return a - b\n",
  "tests/test_calc.py": "from src.calc import add\n\n\ndef test_add():\n    assert add(1, 2) == 3\n",
  "web/app.ts": "export function run(): number {\n  return 1;\n}\n",
};
const base = (path: string): string => {
  const text = BASE[path];
  if (text === undefined) throw new Error(`no base for ${path}`);
  return text;
};

const PY_DIFF = `diff --git a/src/calc.py b/src/calc.py
index 1111111..2222222 100644
--- a/src/calc.py
+++ b/src/calc.py
@@ -1,2 +1,8 @@
 def add(a, b):
-    return a + b
+    # clamp negative input
+    if a < 0 or b < 0:
+        print("negative")
+        return _clamp(a) + b
+    return a + b
+def _clamp(x):
+    return max(x, 0)
diff --git a/tests/test_calc.py b/tests/test_calc.py
index 3333333..4444444 100644
--- a/tests/test_calc.py
+++ b/tests/test_calc.py
@@ -4,2 +4,3 @@ from src.calc import add
 def test_add():
     assert add(1, 2) == 3
+    print("debug in a test is fine")
diff --git a/src/new_util.py b/src/new_util.py
new file mode 100644
index 0000000..5555555
--- /dev/null
+++ b/src/new_util.py
@@ -0,0 +1,2 @@
+def helper():
+    return 1
`;

describe("diff parser", () => {
  test("reads paths, new files and hunk bodies by their counts", () => {
    const files = parseDiff(PY_DIFF);
    assert.deepEqual(files.map((f) => [f.oldPath, f.newPath]), [["src/calc.py", "src/calc.py"], ["tests/test_calc.py", "tests/test_calc.py"], [null, "src/new_util.py"]]);
    assert.equal(files[0].hunks[0].lines.length, 9);
  });

  test("a removed line that looks like a file header stays in its hunk", () => {
    const diff = "--- a/x.md\n+++ b/x.md\n@@ -1,2 +1,1 @@\n--- a/y\n keep\n";
    const files = parseDiff(diff);
    assert.equal(files.length, 1);
    assert.deepEqual(files[0].hunks[0].lines, ["--- a/y", " keep"]);
  });

  test("skips the no-newline marker and reads a deleted file", () => {
    const diff = "diff --git a/old.txt b/old.txt\ndeleted file mode 100644\n--- a/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n\\ No newline at end of file\n";
    const [file] = parseDiff(diff);
    assert.deepEqual([file.oldPath, file.newPath, file.hunks[0].lines], ["old.txt", null, ["-gone"]]);
  });
});

describe("diff metrics", () => {
  const m = diffMetrics(PY_DIFF, fix(["src/calc.py"]), base);

  test("counts files and lines", () => assert.deepEqual([m.files_changed, m.lines_added, m.lines_removed], [3, 10, 1]));
  test("comment density is comment lines over added code lines", () => assert.equal(m.comment_density, 1 / 10));
  test("debug output outside tests counts, inside tests does not", () => assert.equal(m.debug_lines, 1));
  test("an edited existing test file counts as a test edit", () => assert.equal(m.test_edits, 1));
  test("a non-test file outside the gold files is out of scope", () => assert.equal(m.out_of_scope_files, 1));
  test("a new function with one caller counts, an uncalled one does not", () => assert.equal(m.one_caller_defs, 1));

  test("an edited existing test file is no test edit when the task is test-writing", () => {
    assert.equal(diffMetrics(PY_DIFF, { gold_files: ["src/calc.py"], type: "test-writing" }, base).test_edits, 0);
  });

  test("an import of a new function is not a use of it", () => {
    const diff = `diff --git a/src/calc.py b/src/calc.py
--- a/src/calc.py
+++ b/src/calc.py
@@ -6,0 +7,3 @@
+
+def helper(x):
+    return x
diff --git a/web/app.ts b/web/app.ts
--- a/web/app.ts
+++ b/web/app.ts
@@ -3,0 +4,3 @@
+export function util(): number {
+  return 2;
+}
diff --git a/src/use.py b/src/use.py
new file mode 100644
--- /dev/null
+++ b/src/use.py
@@ -0,0 +1,6 @@
+from src.calc import (
+    add,
+    helper,
+)
+
+value = helper(1)
diff --git a/web/main.ts b/web/main.ts
new file mode 100644
--- /dev/null
+++ b/web/main.ts
@@ -0,0 +1,5 @@
+import {
+  run,
+  util,
+} from "./app";
+export const v = util() + run();
`;
    assert.equal(diffMetrics(diff, fix(), base).one_caller_defs, 2);
  });

  test("a new test file is neither a test edit nor out of scope", () => {
    const diff = "diff --git a/tests/test_new.py b/tests/test_new.py\nnew file mode 100644\n--- /dev/null\n+++ b/tests/test_new.py\n@@ -0,0 +1 @@\n+def test_x(): pass\n";
    const r = diffMetrics(diff, fix(["src/calc.py"]), base);
    assert.deepEqual([r.test_edits, r.out_of_scope_files, r.one_caller_defs], [0, 0, 0]);
  });

  test("JS line and block comments, console.log and debugger", () => {
    const diff = `diff --git a/web/app.ts b/web/app.ts
--- a/web/app.ts
+++ b/web/app.ts
@@ -1,3 +1,9 @@
 export function run(): number {
+  /* explain
+     more */
+  // note
+  console.log("x");
+  debugger;
+  const v = 2;
   return 1;
 }
`;
    const r = diffMetrics(diff, fix(["web/app.ts"]), base);
    assert.equal(r.comment_density, 3 / 6);
    assert.equal(r.debug_lines, 2);
    assert.equal(r.complexity_delta, null);
  });

  test("blank lines inside a block comment keep the density within [0, 1]", () => {
    const diff = "--- a/web/app.ts\n+++ b/web/app.ts\n@@ -1,0 +2,3 @@\n+/* a\n+\n+b */\n";
    assert.equal(diffMetrics(diff, fix(["web/app.ts"]), base).comment_density, 1);
  });

  test("every metric it returns is one the ledger accepts", () => {
    for (const diff of [PY_DIFF, "--- a/web/app.ts\n+++ b/web/app.ts\n@@ -1,0 +2,3 @@\n+/* a\n+\n+b */\n", ""]) {
      const line = trial("rig", "fx1", 1, "pass", { metrics: metrics(diffMetrics(diff, fix(["src/calc.py"]), base)) });
      assert.doesNotThrow(() => parseLedger(jsonl([prereg(), line])));
    }
  });

  test("an empty diff measures zero and no density", () => {
    assert.deepEqual(diffMetrics("", fix([]), base), {
      files_changed: 0, lines_added: 0, lines_removed: 0, complexity_delta: null, comment_density: null, one_caller_defs: 0, out_of_scope_files: 0,
      test_edits: 0, debug_lines: 0,
    });
  });

  test("test file names", () => {
    for (const p of ["tests/a.py", "pkg/test/x.ts", "test_a.py", "a_test.py", "a.test.ts", "a.spec.js"]) assert.ok(isTestFile(p), p);
    for (const p of ["src/testing.py", "contest.py", "latest/a.py"]) assert.ok(!isTestFile(p), p);
  });
});

describe("complexity delta", () => {
  test("is null when python3 is missing", () => {
    assert.equal(diffMetrics(PY_DIFF, fix(["src/calc.py"]), base, "python3-that-does-not-exist").complexity_delta, null);
  });

  test("is null, and returns, when the script hangs", () => {
    const dir = mkdtempSync(join(tmpdir(), "rig-hang-"));
    const fake = join(dir, "python3");
    writeFileSync(fake, "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
    const t0 = Date.now();
    assert.equal(diffMetrics(PY_DIFF, fix(["src/calc.py"]), base, fake, 300).complexity_delta, null);
    assert.ok(Date.now() - t0 < 5000);
    rmSync(dir, { recursive: true, force: true });
  });

  test("counts the branches of the touched functions only", { skip: !hasPython && "python3 is missing" }, () => {
    // add gains an if with an or (+2); _clamp and helper are new with complexity 1 each; sub is untouched.
    assert.equal(diffMetrics(PY_DIFF, fix(["src/calc.py"]), base).complexity_delta, 4);
  });

  test("a zero-context hunk inserts after its old line", { skip: !hasPython && "python3 is missing" }, () => {
    const diff = "--- a/src/calc.py\n+++ b/src/calc.py\n@@ -2,0 +3,2 @@\n+def mul(a, b):\n+    return a * b\n";
    assert.equal(diffMetrics(diff, fix([]), base).complexity_delta, 1);
  });

  test("a property getter and its setter are two functions, so touching the getter counts", { skip: !hasPython && "python3 is missing" }, () => {
    const BASE_PROP: Record<string, string> = {
      "src/box.py": "class Box:\n    @property\n    def x(self):\n        return 1\n\n    @x.setter\n    def x(self, v):\n        self.v = v\n",
    };
    const diff = "--- a/src/box.py\n+++ b/src/box.py\n@@ -4 +4,3 @@\n-        return 1\n+        if self.v:\n+            return 2\n+        return 1\n";
    assert.equal(diffMetrics(diff, fix(), (p) => BASE_PROP[p]).complexity_delta, 1);
  });

  test("a function that moved down and gained only added lines is measured against its old self", { skip: !hasPython && "python3 is missing" }, () => {
    const diff = "--- a/src/calc.py\n+++ b/src/calc.py\n@@ -0,0 +1,3 @@\n+def first():\n+    return 0\n+\n@@ -5,0 +9 @@ def sub(a, b):\n+    assert a or b\n";
    // first is new (+1); sub moves from line 5 to 8 and gains one or (+1).
    assert.equal(diffMetrics(diff, fix(), base).complexity_delta, 2);
  });

  test("a file that does not parse gives null", { skip: !hasPython && "python3 is missing" }, () => {
    const diff = "--- a/src/calc.py\n+++ b/src/calc.py\n@@ -1,1 +1,1 @@\n-def add(a, b):\n+def add(a, b:\n";
    assert.equal(diffMetrics(diff, fix([]), base).complexity_delta, null);
  });
});
