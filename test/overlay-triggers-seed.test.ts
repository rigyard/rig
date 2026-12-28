import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { makeFixtureHome } from "./helpers/fixture-home.ts";
import { configCopy, rig, ROOT, runId } from "./helpers/seed.ts";

test("seed composes a Git pack and an overlay with the standard stack", (t) => {
  const root = configCopy(ROOT);
  const { home, cleanup } = makeFixtureHome();
  t.after(() => {
    cleanup();
    rmSync(root, { recursive: true, force: true });
  });

  const source = join(home, "pack-source");
  const overlay = join(home, ".config/rig");
  mkdirSync(join(source, "skills/house-review"), { recursive: true });
  mkdirSync(overlay, { recursive: true });
  writeFileSync(join(source, "skills/house-review/SKILL.md"),
    "---\nname: house-review\ndescription: Check house review conventions.\n---\n\nCheck the project review instructions.\n");
  writeFileSync(join(source, "package.json"), '{"license":"MIT"}\n');
  const git = (...args: string[]) => execFileSync("git", ["-C", source, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  git("init", "--quiet");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "Add review skill");

  writeFileSync(join(overlay, "rig.json"), '{"schema":2}\n');
  const add = rig(root, home, ["pack", "add", pathToFileURL(source).href, "--sha", git("rev-parse", "HEAD"),
    "--path", "skills", "--path", "package.json", "--name", "fixture-kit", "--into", "overlay"]);
  assert.equal(add.code, 0, add.all);
  writeFileSync(join(overlay, "rig.json"), JSON.stringify({
    schema: 2,
    packs: { "fixture-kit": {} },
    fill: {
      "eng:review.after": ["fixture-kit/house-review"],
      triggers: [{ when: "Checking house review conventions", use: "fixture-kit/house-review" }],
    },
  }));

  const plan = rig(root, home, ["plan"]);
  assert.equal(plan.code, 0, plan.all);
  const apply = rig(root, home, ["apply"]);
  assert.equal(apply.code, 0, apply.all);
  const skills = join(home, ".agents/skills");
  assert.ok(existsSync(join(skills, "house-review/SKILL.md")));
  assert.ok(existsSync(join(skills, "craft/SKILL.md")));
  assert.match(readFileSync(join(skills, "craft/references/engineering.md"), "utf8"), /house-review/);
  assert.match(readFileSync(join(home, ".codex/AGENTS.md"), "utf8"), /Checking house review conventions/);
  const repeated = rig(root, home, ["plan"]);
  assert.equal(repeated.code, 0, repeated.all);
  assert.match(repeated.stdout, /^0 changes, 0 blocks$/m);
  const undo = rig(root, home, ["apply", "--undo", runId(apply.stdout)]);
  assert.equal(undo.code, 0, undo.all);
  assert.ok(!existsSync(join(skills, "house-review/SKILL.md")));
});
