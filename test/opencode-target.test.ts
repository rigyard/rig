import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fixture } from "./world.helpers.ts";

describe("opencode target record", () => {
  test("loads as a harness and reads skills from its global config dir", () => {
    const fx = fixture();
    try {
      const target = fx.load().targets.get("opencode")!;
      assert.equal(target.name, "opencode");
      assert.equal(target.root, "~/.config/opencode");
      assert.ok(target.reads.skills.some((d) => d.path === "~/.config/opencode/skills" && d.writable));
      assert.equal(target.units!.command!.dir, "~/.config/opencode/commands");
      assert.equal(target.hide.method, "none");
    } finally {
      fx.cleanup();
    }
  });
});
