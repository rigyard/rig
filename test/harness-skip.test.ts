import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { setup } from "./pstack.helpers.ts";

/** A fixture HOME without the given root dirs, removed after the test. */
function without(t: TestContext, ...roots: string[]) {
  const s = setup();
  t.after(() => s.fx.cleanup());
  for (const root of roots) rmSync(s.fx.path(root), { recursive: true });
  return s;
}

describe("a harness whose root dir is absent", () => {
  test("gets no op and one info line, and apply does not create its root", (t) => {
    const s = without(t, ".codex", ".cursor");
    const p = s.rig(["plan"]);
    assert.equal(p.code, 0, p.stdout + p.stderr);
    assert.doesNotMatch(p.stdout, /^(create|update|adopt|block) +\S+ +(codex|cursor) /m);
    assert.match(p.stdout + p.stderr, /absent codex harness: ~\/\.codex does not exist/);
    assert.match(p.stdout + p.stderr, /absent cursor harness: ~\/\.cursor does not exist/);
    assert.equal(s.rig(["apply"]).code, 0);
    assert.ok(!existsSync(s.fx.path(".codex")) && !existsSync(s.fx.path(".cursor")));
    assert.match(s.rig(["plan"]).stdout, /^0 changes, 0 blocks$/m);
  });

  test("is not an error when every harness is absent", (t) => {
    const s = without(t, ".claude", ".codex", ".cursor", ".omp", ".gemini", ".config/opencode");
    const p = s.rig(["plan"]);
    assert.equal(p.code, 0, p.stdout + p.stderr);
    assert.match(p.stdout, /^0 changes, 0 blocks$/m);
  });

  test("leaves a clean plan when its root is removed after an apply", (t) => {
    const s = without(t);
    assert.equal(s.rig(["apply"]).code, 0);
    rmSync(s.fx.path(".cursor"), { recursive: true });
    const a = s.rig(["apply"]);
    assert.equal(a.code, 0, a.stdout + a.stderr);
    assert.ok(!existsSync(s.fx.path(".cursor")), "apply does not recreate the removed root");
    assert.match(s.rig(["plan"]).stdout, /^0 changes, 0 blocks$/m);
  });

  test("is also skipped when the overlay skip_harnesses names an installed one", (t) => {
    const s = setup({ home: { ".config/rig/rig.json": '{"schema": 2, "skip_harnesses": ["cursor"]}\n' } });
    t.after(() => s.fx.cleanup());
    const p = s.rig(["plan"]);
    assert.equal(p.code, 0, p.stdout + p.stderr);
    assert.match(p.stdout, /^info absent cursor harness: skip_harnesses names it$/m);
    assert.doesNotMatch(p.stdout, /^create +\S+ +cursor /m);
  });
});
