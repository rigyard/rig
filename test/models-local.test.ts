// Local model choices: the overlay models/tiers.json and models/roles.json replace repo values, and a role with no
// effort renders the bare model token.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { fixtureText, modelsHome } from "./models-cmd.helpers.ts";
import { baseRoles } from "./models.helpers.ts";
import { json, setup } from "./pstack.helpers.ts";
import { baseJson } from "./world.helpers.ts";

const CONFIG = "modelRoles:\n  task: old/model:auto\n  advisor: old/model:medium\n  plan: old/model:high\n  default: old/model\n";
const TIERS = { schema: 1, tiers: { fast: { omp: "local/fast" }, strong: { omp: "local/strong" }, reason: { omp: "local/reason" }, cheap: { omp: "local/cheap" } } };
const ROLES = { schema: 1, consumers: { omp: { default: ["cheap"] } } };

/** `shipped` keeps this repo's tiers.json, which names no omp model. */
function home(t: TestContext, files: Record<string, string>, shipped = false) {
  const s = setup({ home: shipped ? { "rig/models/tiers.json": json(baseJson("models/tiers.json")), ...files } : files });
  t.after(() => s.fx.cleanup());
  return s;
}

describe("local model choices", () => {
  test("an overlay replaces tier cells and roles, and a role with no effort renders the bare model", (t) => {
    const s = home(t, {
      // the file already holds what the local tables render, so the first apply adopts it
      ".omp/agent/config.yml": "modelRoles:\n  task: local/fast:auto\n  advisor: local/strong:medium\n  plan: local/reason:high\n  default: local/cheap\n",
      ".config/rig/models/tiers.json": json(TIERS),
      ".config/rig/models/roles.json": json(ROLES),
    });
    const a = s.rig(["apply"]);
    assert.equal(a.code, 0, a.stdout + a.stderr);
    assert.match(s.read(".omp/agent/pstack-models.md"), /^swarm workers: local\/fast:medium$/m);
    assert.match(s.rig(["models"]).stdout, /^omp +fast +local\/fast +local tiers\.json$/m);
    assert.match(s.rig(["plan"]).stdout, /^0 changes, 0 blocks$/m);
  });

  test("a config.yml that differs from the local choice blocks and keeps its bytes", (t) => {
    const s = home(t, { ".omp/agent/config.yml": CONFIG, ".config/rig/models/tiers.json": json(TIERS), ".config/rig/models/roles.json": json(ROLES) });
    const p = s.rig(["plan"]);
    assert.equal(p.code, 1, p.stdout);
    assert.match(p.stdout, /E_ADOPT_MISMATCH/);
    assert.equal(s.read(".omp/agent/config.yml"), CONFIG);
  });

  test("a role with no effort renders on the separate-key harnesses too", (t) => {
    const s = home(t, {
      ".config/rig/models/roles.json": json({ schema: 1, consumers: {
        agents: { "rig-agent": ["strong"] }, codex: { default: ["strong"] }, pstack: { "swarm workers": ["fast"] },
      } }),
    });
    const a = s.rig(["apply"]);
    assert.equal(a.code, 0, a.stdout + a.stderr);
    assert.doesNotMatch(s.read(".claude/agents/rig-agent.md"), /^effort:/m);
    assert.doesNotMatch(s.read(".codex/agents/rig-agent.toml"), /model_reasoning_effort/);
    assert.doesNotMatch(s.read(".codex/config.toml"), /reasoning_effort/);
    assert.match(s.read(".codex/pstack-models.md"), /^swarm workers: gpt-6\.1-terra$/m);
    assert.match(s.read(".claude/rules/pstack-models.md"), /^swarm workers: sonnet$/m);
  });

  test("a role with no effort leaves an existing effort key of a user file as it is", (t) => {
    const roles = baseRoles();
    roles.consumers.fleet.reviewer = [roles.consumers.fleet.reviewer[0]];
    // Cursor writes model and effort as one token, so its file must hold the bare model to match.
    const cursor = fixtureText("cursor-agents/reviewer.md").replace(/^(model: [^\[\n]+)\[effort=\w+\]$/m, "$1");
    const s = modelsHome({ roles, files: { ".cursor/agents/reviewer.md": cursor } });
    t.after(() => s.fx.cleanup());
    const a = s.rig(["apply"]);
    assert.equal(a.code, 0, a.stdout + a.stderr);
    assert.equal(s.read(".claude/agents/reviewer.md"), fixtureText("claude-agents/reviewer.md"));
    assert.match(s.read(".claude/rules/orchestration.md"), /^\| reviewer +\| Bravo, high, read-only/m);
    assert.match(s.rig(["plan"]).stdout, /^0 changes, 0 blocks$/m);
  });

  test("rig models set creates the local file for a harness the repo names no model for, tier by tier", (t) => {
    const s = home(t, { ".omp/agent/config.yml": "symbolPreset: ascii\n" }, true);
    const repo = s.read("rig/models/tiers.json");
    for (const tier of ["reason", "strong", "fast", "cheap"]) {
      const r = s.rig(["models", "set", tier, `local/${tier}`, "--harness", "omp"]);
      assert.equal(r.code, 0, `${tier}: ${r.stdout}${r.stderr}`);
    }
    assert.equal(s.read("rig/models/tiers.json"), repo);
    assert.equal(JSON.parse(s.read(".config/rig/models/tiers.json")).tiers.cheap.omp, "local/cheap");
    assert.match(s.read(".omp/agent/pstack-models.md"), /^swarm workers: local\/fast:medium$/m);
  });

  test("the repo names no omp model, so a config.yml stays unmanaged", (t) => {
    const s = home(t, { ".omp/agent/config.yml": CONFIG }, true);
    const a = s.rig(["apply"]);
    assert.equal(a.code, 0, a.stdout + a.stderr);
    assert.equal(s.read(".omp/agent/config.yml"), CONFIG);
  });
});
