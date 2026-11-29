// No committed evals file names a URL. Judge endpoints come only from environment variables.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCOPE = ["scripts/evals", "evals", "docs/design/evals-v2.md"];
const URL_SCHEME = /https?:\/\//i;

test("scripts/evals, evals/ and the v2 design doc hold no http or https URL", () => {
  const listed = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...SCOPE], { cwd: ROOT, encoding: "utf8" });
  assert.equal(listed.status, 0, listed.stderr);
  const files = listed.stdout.split("\0").filter(Boolean);
  assert.ok(files.includes("docs/design/evals-v2.md") && files.includes("scripts/evals/judge.ts"), "the file list is empty or misses the scope");
  const hits = files.filter((f) => {
    try {
      return URL_SCHEME.test(readFileSync(join(ROOT, f), "latin1"));
    } catch {
      return false;
    }
  });
  assert.deepEqual(hits, []);
});
