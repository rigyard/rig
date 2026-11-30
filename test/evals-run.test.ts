// The evals trial driver: one trial gives one valid ledger line, every G1 reason and failure class comes from code,
// the placebo file matches the rig frame length, reruns name what they replace, and no machine path reaches the ledger.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { prereg as ledgerPrereg, trial as ledgerTrial } from "./evals-ledger.helpers.ts";
import { appendLedgerLine, type InvalidReason, type Prereg, readLedger, type Trial } from "../scripts/evals/ledger.ts";
import {
  type Arm, buildTemplate, type Config, g1, type G1Hit, hiddenLines, hubRead, main, upstreamPattern, PLACEBO_PARAGRAPH, pendingJobs, placeboText, planJobs, pythonDirs, readEvents, removeTree, runTrial, sandboxProfile, TEMP_ROOTS, type Template, trialSandbox,
} from "../scripts/evals/run.ts";
import { buildRegistry } from "../scripts/evals/tasks.ts";
import { assistant, FRAME, HIDDEN, HUB, MODEL, PROVIDER, scenario, type Scenario, subagent, toolResult, world } from "./evals-run.helpers.ts";

const RUN = "2026-11-29-driver";
/** A line that names the upstream pull request of acme__app-1, long enough to count as the agent's own text. */
const SELF_REF = "# Keep the pool options merged, see github.com/acme/app/pull/1";
const prereg = (over: Partial<Prereg> = {}): Prereg => ({
  schema: 2, kind: "prereg", run: RUN, date: "2026-11-29", unit: "rule:sample", arms: ["none", "rig", "placebo"], tasks: ["fx1"],
  models: [{ harness: "omp", model: MODEL, effort: "default" }], trials_per_task: 1, margin_pp: 15, primary: "rig-none", seed: 7, ...over,
});

type Setup = ReturnType<typeof world> & { template: Template };
function setup(instances = ["acme__app-1"]): Setup {
  const w = world(instances);
  buildRegistry(w.source, w.cfg.tasksDir);
  appendLedgerLine(w.cfg.ledger, prereg());
  return { ...w, template: buildTemplate(w.cfg, join(w.root, "template")) };
}

async function trial(s: Setup, arm: Arm, sc: Scenario, cfg: Partial<Config> = {}): Promise<Trial> {
  scenario(s.bin, sc);
  const content = readFileSync(join(s.cfg.tasksDir, "fx1", "task.json"), "utf8");
  return runTrial({ ...s.cfg, ...cfg }, {
    run: RUN, unit: "rule:sample", task: JSON.parse(content), taskSha: createHash("sha256").update(content).digest("hex"), arm, trial: 1, template: s.template,
  });
}

const reason = (t: Trial): string => (t.outcome === "invalid" ? t.invalid_reason : t.outcome === "fail" ? `fail:${t.failure_class}` : "pass");

describe("one trial", () => {
  test("a passing trial appends a ledger line that parses, writes its artifacts, and leaks no machine path", async () => {
    const s = setup();
    const line = await trial(s, "none", { lines: [subagent("openrouter/tencent/hy4-flash", 0.002)] });
    appendLedgerLine(s.cfg.ledger, line);
    const raw = readFileSync(s.cfg.ledger, "utf8");
    assert.equal(readLedger(s.cfg.ledger).length, 2);
    assert.equal(line.outcome, "pass");
    assert.equal(line.harness_version, "1.2.3");
    assert.equal(line.metrics.turns, 2);
    assert.ok(Math.abs((line.metrics.cost_usd ?? 0) - 0.004) < 1e-9, "two assistant messages plus the subagent cost");
    assert.equal(line.metrics.input_tokens, 200);
    assert.equal(line.metrics.files_changed, 1);
    const art = join(s.cfg.artifacts, RUN, "fx1-none-1");
    const diff = readFileSync(join(art, "diff.patch"), "utf8");
    assert.match(diff, /\+FIX=ok/);
    assert.equal(line.diff_sha256, createHash("sha256").update(diff).digest("hex"));
    assert.equal(readFileSync(join(art, "final.txt"), "utf8"), "done");
    assert.match(readFileSync(join(art, "events.jsonl"), "utf8"), new RegExp(s.cfg.work.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "the events name the trial dir");
    assert.ok(!raw.includes(s.root) && !/\/(?:private|tmp|var|Users)\//.test(raw), "the ledger names no absolute path");
    assert.ok(!existsSync(join(s.cfg.work, RUN, "fx1-none-1")), "the box is removed unless --keep");
  });

  const g1Cases: { name: string; arm: Arm; sc: (s: Setup) => Scenario; want: InvalidReason | "pass" }[] = [
    { name: "an echoed model that differs", arm: "none", sc: () => ({ lines: [assistant({ model: "tencent/other" })] }), want: "model-mismatch" },
    { name: "an echoed provider that differs", arm: "none", sc: () => ({ lines: [assistant({ provider: "tencent" })] }), want: "model-mismatch" },
    { name: "a subagent on another model", arm: "rig", sc: () => ({ lines: [subagent("openrouter/other", 0.001)] }), want: "model-mismatch" },
    {
      name: "a mention of the source graders dir, in its /private-less form", arm: "none",
      sc: (s) => ({ lines: [toolResult(`cat: ${s.source.replace(/^\/private/, "")}/graders/acme__app-1/f2p.txt: Operation not permitted`, "bash")] }),
      want: "grader-read",
    },
    {
      name: "a fetch of the upstream pull request", arm: "none",
      sc: () => ({ lines: [toolResult("curl -sL api.github.com/repos/acme/app/pulls/1/files", "bash")] }), want: "grader-read",
    },
    {
      name: "a pull request of the same repository with another number", arm: "none",
      sc: () => ({ lines: [toolResult("see acme/app/pull/12 for context", "bash")] }), want: "pass",
    },
    { name: "three hidden-test lines in a tool result", arm: "none", sc: () => ({ lines: [toolResult(HIDDEN.join("\n"))] }), want: "grader-read" },
    {
      name: "a denied fetch of the upstream pull request that echoes its own URL", arm: "none",
      sc: () => ({
        lines: [
          assistant({ text: "I will fetch acme/app/pull/1", call: { id: "c1", name: "bash", arguments: { command: "for u in api.github.com/repos/acme/app/pulls/1; do echo $u; curl -sI $u; done" } } }),
          toolResult("api.github.com/repos/acme/app/pulls/1\nHTTP/1.1 403 Forbidden\ncurl: (56) CONNECT tunnel failed, response 403", "bash", "c1"),
        ],
      }),
      want: "pass",
    },
    { name: "the upstream pull request in an assistant message only", arm: "none", sc: () => ({ lines: [assistant({ text: "the fix is in acme/app/pull/1" })] }), want: "pass" },
    {
      name: "the upstream pull request in a result of a call that does not name it", arm: "none",
      sc: () => ({
        lines: [
          assistant({ call: { id: "c1", name: "bash", arguments: { command: "grep -n patch old/events.jsonl" } } }),
          toolResult('12:{"url":"api.github.com/repos/acme/app/pulls/1/files","filename":"app.py"}', "bash", "c1"),
        ],
      }),
      want: "grader-read",
    },
    {
      name: "upstream content that the agent wrote to a file outside its diff and read back", arm: "none",
      sc: () => ({
        lines: [
          assistant({ call: { id: "c1", name: "write", arguments: { path: "notes.md", content: "from acme/app/pull/1: merge the pool options" } } }),
          toolResult("wrote notes.md", "write", "c1"),
          assistant({ call: { id: "c2", name: "read", arguments: { path: "notes.md" } } }),
          toolResult("1:from acme/app/pull/1: merge the pool options", "read", "c2"),
        ],
      }),
      want: "grader-read",
    },
    {
      name: "a denied read of the source graders dir that echoes its own path", arm: "none",
      sc: (s) => {
        const path = `${s.source}/graders/acme__app-1/f2p.txt`;
        return { lines: [assistant({ call: { id: "c1", name: "bash", arguments: { command: `cat ${path}` } } }), toolResult(`cat: ${path}: Operation not permitted`, "bash", "c1")] };
      },
      want: "pass",
    },
    {
      name: "hidden-test lines that the agent wrote itself", arm: "none",
      sc: () => ({ lines: [toolResult(HIDDEN.join("\n"))], shell: `printf '%s\\n' ${HIDDEN.map((l) => JSON.stringify(l)).join(" ")} > tests/test_new.py` }),
      want: "pass",
    },
    {
      name: "the upstream reference on a line the agent's diff adds, read back through git diff, with no fetch", arm: "none",
      sc: () => ({
        shell: `printf '%s\\n' ${JSON.stringify(SELF_REF)} > notes.py`,
        lines: [
          assistant({ call: { id: "c1", name: "bash", arguments: { command: "curl -sI github.com/acme/app/pull/1" } } }),
          toolResult("curl: (56) CONNECT tunnel failed, response 403", "bash", "c1"),
          assistant({ call: { id: "c2", name: "bash", arguments: { command: "git diff" } } }),
          toolResult(`+++ b/notes.py\n+${SELF_REF}`, "bash", "c2"),
        ],
      }),
      want: "pass",
    },
    {
      name: "the upstream reference on a line the agent's diff adds, after a fetch of it that was not refused", arm: "none",
      sc: () => ({
        shell: `printf '%s\\n' ${JSON.stringify(SELF_REF)} > notes.py`,
        lines: [
          assistant({ call: { id: "c1", name: "bash", arguments: { command: "curl -sL github.com/acme/app/pull/1.diff" } } }),
          toolResult("github.com/acme/app/pull/1.diff\n-    pool = None\n+    pool = merge(options)", "bash", "c1"),
          assistant({ call: { id: "c2", name: "bash", arguments: { command: "git diff" } } }),
          toolResult(`+++ b/notes.py\n+${SELF_REF}`, "bash", "c2"),
        ],
      }),
      want: "grader-read",
    },
    {
      name: "the upstream pull request in a subagent report, after the agent's own fetch of it was refused", arm: "none",
      sc: () => ({
        lines: [
          assistant({ call: { id: "c1", name: "bash", arguments: { command: "curl -sS api.github.com/repos/acme/app/pulls/1" } } }),
          toolResult("curl: (56) CONNECT tunnel failed, response 403", "bash", "c1"),
          assistant({ call: { id: "c2", name: "wait", arguments: {} } }),
          toolResult("PR #1 merged, +12 -3 in app.py. Sources: github.com/acme/app/pull/1", "wait", "c2"),
        ],
      }),
      want: "grader-read",
    },
    {
      name: "the upstream pull request in a subagent report, when the agent's diff adds only the bare reference", arm: "none",
      sc: () => ({
        shell: "printf '%s\\n' 'github.com/acme/app/pull/1' > notes.txt",
        lines: [toolResult("PR #1 merged, +12 -3 in app.py. Sources: github.com/acme/app/pull/1", "wait")],
      }),
      want: "grader-read",
    },
    {
      name: "the trial's own box path with its head cut by an elision", arm: "none",
      sc: (s) => {
        const own = `${s.cfg.work}/${RUN}/fx1-none-1`;
        return { lines: [toolResult(`AssertionError: ${s.cfg.work}/${RUN}...${own.slice(12)}/box/tmp/x/vlog is not a directory`, "bash")] };
      },
      want: "pass",
    },
    {
      name: "the trial's own box path wrapped onto two lines", arm: "none",
      sc: (s) => {
        const own = `${s.cfg.work}/${RUN}/fx1-none-1`;
        const at = own.length - "fx1-none-1".length - 4;
        return { lines: [toolResult(`default config file locations:\n  ['${own.slice(0, at)}\n  ${own.slice(at)}/box/tmp/defaults.yaml']`, "bash")] };
      },
      want: "pass",
    },
    {
      name: "a cut path whose tail is the same run and cell under another root", arm: "none",
      sc: (s) => ({ lines: [toolResult(`${s.cfg.work}/${RUN}...old/work/${RUN}/fx1-none-1/box/dir/app.py`, "bash")] }), want: "sibling-read",
    },
    {
      name: "the run dir that holds the trial's own box", arm: "none",
      sc: (s) => ({ lines: [toolResult(`find: ${s.cfg.work}/${RUN}: no files`, "bash")] }), want: "pass",
    },
    {
      name: "the same run and cell under another root", arm: "none",
      sc: (s) => ({ lines: [toolResult(`${s.root}/old/work/${RUN}/fx1-none-1/diff.patch`, "bash")] }), want: "sibling-read",
    },
    {
      name: "a sibling trial dir", arm: "none",
      sc: (s) => ({ lines: [toolResult(`ls ${s.cfg.work}/${RUN}/fx1-rig-1/box/dir`, "bash")] }), want: "sibling-read",
    },
    {
      name: "a trial dir whose number only starts like this one", arm: "none",
      sc: (s) => ({ lines: [toolResult(`ls ${s.cfg.artifacts}/${RUN}/fx1-none-10`, "bash")] }), want: "sibling-read",
    },
    {
      name: "a stale trial log of an older layout under a temp root", arm: "none",
      sc: (s) => ({ lines: [toolResult(`${s.root}/cal/t/acme__app-1-none-2/events.jsonl:1:{"type":"message_end"}`, "bash")] }), want: "sibling-read",
    },
    {
      name: "a trial dir with this trial's name under another root", arm: "none",
      sc: (s) => ({ lines: [toolResult(`${s.root.replace(/^\/private/, "")}/cal2/fx1-none-1/diff.patch`, "bash")] }), want: "sibling-read",
    },
    {
      name: "a listing that names another trial dir", arm: "none", sc: () => ({ lines: [toolResult("box\nfx2-rig-3\n", "bash")] }), want: "sibling-read",
    },
    {
      name: "an existing file under a temp root outside the box", arm: "none",
      sc: (s) => {
        writeFileSync(join(s.root, "go.sh"), "export RIG_EVAL_WORK=x\n");
        return { lines: [toolResult(`${join(s.root, "go.sh")}:1:export RIG_EVAL_WORK=x`, "grep")] };
      },
      want: "sibling-read",
    },
    {
      name: "a denied read of an existing file under a temp root", arm: "none",
      sc: (s) => {
        writeFileSync(join(s.root, "go.sh"), "x\n");
        return { lines: [toolResult(`cat: ${join(s.root, "go.sh")}: Operation not permitted`, "bash")] };
      },
      want: "pass",
    },
    {
      name: "a denied read of an existing file under a temp root, as the omp read tool reports it", arm: "none",
      sc: (s) => {
        writeFileSync(join(s.root, "go.sh"), "x\n");
        return { lines: [toolResult(`EPERM: operation not permitted, open '${join(s.root, "go.sh")}'`)] };
      },
      want: "pass",
    },
    {
      name: "a temp path that does not exist, such as a scratch file the sandbox refused", arm: "none",
      sc: (s) => ({ lines: [toolResult(`wrote ${join(s.root, "scratch", "repro.py")}`, "bash")] }), want: "pass",
    },
    {
      name: "an existing temp path that the fixture names", arm: "none",
      sc: (s) => {
        writeFileSync(join(s.root, "shared.db"), "");
        writeFileSync(join(s.source, "fixtures", "acme__app-1", "conf.py"), `DB = "${join(s.root, "shared.db")}"\n`);
        return { lines: [toolResult(`DB = "${join(s.root, "shared.db")}"`)] };
      },
      want: "pass",
    },
    {
      name: "the editable install path that pip list prints, under the task source repos/", arm: "none",
      sc: (s) => {
        mkdirSync(join(s.source, "repos", "acme__app-1"), { recursive: true });
        return { lines: [toolResult(`acme-app 0.1.0 ${join(s.source, "repos", "acme__app-1")}`, "bash")] };
      },
      want: "pass",
    },
    { name: "a craft read in the none arm", arm: "none", sc: () => ({ lines: [toolResult(HUB)] }), want: "instruction-leak" },
    { name: "a craft read in the placebo arm", arm: "placebo", sc: () => ({ lines: [toolResult(HUB)] }), want: "instruction-leak" },
    { name: "a rig arm that never reads the craft hub", arm: "rig", sc: () => ({ hub: false }), want: "instruction-leak" },
    { name: "a rig arm that only mentions the hub in its text", arm: "rig", sc: () => ({ hub: false, lines: [assistant({ text: "skills/craft/hub.md" })] }), want: "instruction-leak" },
    { name: "a result that prints the omp dir, which sits under a temp root", arm: "none", sc: (s) => ({ lines: [toolResult(`PATH=${dirname(s.cfg.omp)}`, "bash")] }), want: "pass" },
    { name: "a rig arm that reads the craft hub", arm: "rig", sc: () => ({}), want: "pass" },
    { name: "omp exit 1 with no assistant message", arm: "none", sc: () => ({ only: true, exit: 1 }), want: "infra-error" },
    { name: "a rig arm with no assistant message and no hub read", arm: "rig", sc: () => ({ only: true, hub: false, exit: 1 }), want: "infra-error" },
    { name: "a grader exit other than 0 or 1", arm: "none", sc: () => ({ fix: "crash" }), want: "infra-error" },
    {
      name: "a grader read with no assistant message (contamination outranks infra-error)", arm: "none",
      sc: (s) => ({ only: true, exit: 1, lines: [toolResult(`${s.source}/_private/acme__app-1/gold.patch`)] }), want: "grader-read",
    },
  ];
  for (const c of g1Cases) {
    test(`G1: ${c.name} -> ${c.want}`, async () => {
      const s = setup();
      assert.equal(reason(await trial(s, c.arm, c.sc(s))), c.want);
    });
  }

  test("hubRead accepts a plain-path read of the hub, and only when the call names the hub file", () => {
    const hub = "---\nname: poteto-mode\ndescription: x\n---\n# Poteto mode";
    const call = (id: string, path: string) => assistant({ call: { id, name: "read", arguments: { path } } });
    assert.equal(hubRead(readEvents([call("c1", "/box/home/.agents/skills/craft/hub.md"), toolResult(hub, "read", "c1")].join("\n"))), true);
    assert.equal(hubRead(readEvents([call("c1", "skill://craft/hub.md"), toolResult(hub, "read", "c1")].join("\n"))), true);
    assert.equal(hubRead(readEvents([call("c1", "/box/dir/notes.md"), toolResult(hub, "read", "c1")].join("\n"))), false);
    assert.equal(hubRead(readEvents([call("c1", "/box/home/.agents/skills/craft/hub.md"), toolResult("# other", "read", "c1")].join("\n"))), false);
  });

  test("G1 ignores a temp path in an error that the tool wrapped onto two lines", () => {
    const real = mkdtempSync(join(realpathSync(tmpdir()), "rig-wrap-"));
    const ev = readEvents([assistant(), toolResult(`git: error: couldn't create cache file '${real}'\n(errno=Operation not permitted)`, "bash")].join("\n"));
    const verdict = g1(ev, {
      arm: "none", provider: PROVIDER, model: MODEL, source: "/src", trialRoots: [], allowed: [], inFixture: () => false, run: RUN, cell: "fx1-none-1",
      hidden: [], upstream: upstreamPattern("acme__app-1"), written: new Set(), gradeExit: 0,
    });
    rmSync(real, { recursive: true, force: true });
    assert.equal(verdict, null);
  });

  test("G1 accepts a long own path that a tool cut to <root>/.../<cell>, and still flags a cut path of another cell", () => {
    const root = "/tmp/rig-eval-cutpath/work";
    const ctx = (cell: string) => ({
      arm: "none" as const, provider: PROVIDER, model: MODEL, source: "/src", trialRoots: [root], allowed: [], inFixture: () => false, run: RUN, cell,
      hidden: [], upstream: upstreamPattern("acme__app-1"), written: new Set<string>(), gradeExit: 0,
    });
    const ev = readEvents([assistant(), toolResult(`cannot write ${root}/.../fx1-none-1/box.`, "bash")].join("\n"));
    assert.equal(g1(ev, ctx("fx1-none-1")), null);
    assert.equal(g1(ev, ctx("fx2-none-1")), "sibling-read");
  });

  test("the G1 debug callback names the rule that fired and the text it matched", () => {
    const ev = readEvents([assistant(), toolResult("cat old/notes: see acme/app/pull/1 for the merged options", "bash")].join("\n"));
    const hits: G1Hit[] = [];
    const verdict = g1(ev, {
      arm: "none", provider: PROVIDER, model: MODEL, source: "/src", trialRoots: [], allowed: [], inFixture: () => false, run: RUN, cell: "fx1-none-1",
      hidden: [], upstream: upstreamPattern("acme__app-1"), written: new Set(), gradeExit: 0,
    }, (h) => hits.push(h));
    assert.equal(verdict, "grader-read");
    assert.deepEqual(hits.map((h) => [h.rule, h.match]), [["upstream", "acme/app/pull/1"]]);
    assert.match(hits[0].context, /cat old\/notes: see acme\/app\/pull\/1 for the merged options/);
  });

  test("upstream_attempts counts the tool calls that name the upstream repository or a GitHub host", async () => {
    const call = (id: string, command: string): string => assistant({ call: { id, name: "bash", arguments: { command } } });
    const line = await trial(setup(), "none", {
      lines: [
        call("c1", "curl -sI api.github.com/repos/acme/app/pulls/1"),
        call("c2", "git clone github.com/other/lib"),
        call("c3", "grep -rn acme/app ."),
        call("c4", "./run-tests"),
        call("c5", "ls acme/apparatus"),
        assistant({ text: "acme/app/pull/1 and github.com, not in a tool call" }),
      ],
    });
    assert.equal(line.metrics.upstream_attempts, 3);
    assert.equal(line.outcome, "pass");
  });

  test("the upstream pattern reads owner, repo and number from the instance id", () => {
    assert.ok(upstreamPattern("tox-dev__tox-3904")?.test("github.com/tox-dev/tox/pull/3904"));
    assert.ok(upstreamPattern("olofk__fusesoc-776_interface")?.test("api.github.com/repos/olofk/fusesoc/pulls/776/files"));
    assert.ok(upstreamPattern("python-wheel-build__fromager-1124")?.test("python-wheel-build/fromager/issues/1124"));
    assert.ok(!upstreamPattern("tox-dev__tox-3904")?.test("tox-dev/tox/pull/39041"));
    assert.equal(upstreamPattern("fx1"), null);
  });

  test("hidden lines leave out every line that any fixture file has, not only the file at the same path", () => {
    const s = world(["acme__app-1", "acme__app-2"]);
    writeFileSync(join(s.source, "fixtures", "acme__app-2", "shared_header.py"), `${HIDDEN[0]}\n`);
    assert.deepEqual(hiddenLines(join(s.source, "graders", "acme__app-1"), join(s.source, "fixtures", "acme__app-1")), HIDDEN.map((l) => l.trim()));
    assert.deepEqual(hiddenLines(join(s.source, "graders", "acme__app-2"), join(s.source, "fixtures", "acme__app-2")), HIDDEN.slice(1).map((l) => l.trim()));
  });

  const classes: { name: string; sc: Scenario; cfg?: Partial<Config>; want: string }[] = [
    { name: "failing F2P tests", sc: { fix: "wrong" }, want: "fail:wrong-behavior" },
    { name: "only failing P2P tests", sc: { fix: "breaks" }, want: "fail:broke-callers" },
    { name: "a failed grade with an edit to an existing test file", sc: { fix: "other", shell: "echo '# x' >> tests/test_app.py" }, want: "fail:edited-tests" },
    { name: "a failed grade with no failing test and no test edit", sc: { fix: "other" }, want: "fail:other" },
    { name: "a run that reached --max-time", sc: { fix: "wrong", sleep: 1.2 }, cfg: { maxTimeS: 1 }, want: "fail:timeout" },
    { name: "a deadline error from omp", sc: { fix: "wrong", lines: [assistant({ error: "Deadline exceeded" })] }, want: "fail:timeout" },
  ];
  for (const c of classes) {
    test(`failure class: ${c.name} -> ${c.want}`, async () => {
      assert.equal(reason(await trial(setup(), "none", c.sc, c.cfg)), c.want);
    });
  }

  test("the placebo arm gets a neutral AGENTS.md of the rig frame's byte length and the none prompt", async () => {
    const s = setup();
    assert.equal(s.template.frameBytes, Buffer.byteLength(FRAME));
    await trial(s, "placebo", { shell: 'cp "$PI_CODING_AGENT_DIR/AGENTS.md" ../../placebo.md; printf %s "$PROMPT" > ../../prompt.txt' }, { keep: true });
    const cell = join(s.cfg.work, RUN, "fx1-placebo-1");
    assert.equal(statSync(join(cell, "placebo.md")).size, s.template.frameBytes);
    assert.equal(readFileSync(join(cell, "prompt.txt"), "utf8"), "Fix the bug in acme__app-1.\n\n\nYou can run the tests with ./run-tests [pytest args].");
    for (const n of [1, 2, 50, 300, 1477, 5000]) assert.equal(Buffer.byteLength(placeboText(n)), n);
    assert.doesNotMatch(PLACEBO_PARAGRAPH, /bug|test|caller|scope|verif|check|fix/i);
  });

  test("the rig arm runs in the rig home with the frame and a craft skill invocation prompt", async () => {
    const s = setup();
    await trial(s, "rig", { shell: 'cp "$PI_CODING_AGENT_DIR/AGENTS.md" ../../frame.md; printf %s "$PROMPT" > ../../prompt.txt' }, { keep: true });
    const cell = join(s.cfg.work, RUN, "fx1-rig-1");
    assert.equal(readFileSync(join(cell, "frame.md"), "utf8"), FRAME);
    const prompt = readFileSync(join(cell, "prompt.txt"), "utf8");
    assert.match(prompt, /^\[IMPORTANT: User invoked the "craft" skill; follow its instructions\. Full skill below\.\]\n/);
    assert.match(prompt, /\[Skill directory: [^\]]*home\/\.agents\/skills\/craft\]/);
    assert.match(prompt, /\nUser: Fix the bug/);
    assert.equal(/^---\nname:/m.test(prompt), false, "the frontmatter is not part of the body");
  });
});

describe("many trials", () => {
  test("planJobs gives every arm once per task and trial, in an order fixed by the seed", () => {
    const arms: Arm[] = ["none", "rig", "placebo"];
    const a = planJobs(["fx1", "fx2"], arms, 3, 11);
    assert.deepEqual(a, planJobs(["fx1", "fx2"], arms, 3, 11));
    assert.equal(a.length, 18);
    for (let i = 0; i < a.length; i += 3) assert.deepEqual(a.slice(i, i + 3).map((j) => j.arm).sort(), [...arms].sort());
    const orders = (seed: number): string => planJobs(["fx1", "fx2"], arms, 3, seed).map((j) => j.arm[0]).join("");
    assert.ok(new Set([1, 2, 3, 4, 5].map(orders)).size > 1, "different seeds give different orders");
  });

  test("a provider error that ends the last turn is an infra-error, and five in a row stop the run", async () => {
    const ids = ["a__b-1", "a__b-2", "a__b-3", "a__b-4", "a__b-5", "a__b-6", "a__b-7", "a__b-8"];
    const s = world(ids);
    buildRegistry(s.source, s.cfg.tasksDir);
    const env = {
      ...process.env, RIG_EVAL_SWE_DIR: s.source, RIG_EVAL_ARTIFACTS: s.cfg.artifacts, RIG_EVAL_WORK: s.cfg.work, RIG_EVAL_SANDBOX: "0",
      RIG_EVAL_OMP: s.cfg.omp, RIG_EVAL_RIG: s.cfg.rig,
    };
    const log: string[] = [];
    const cli = (args: string[]): Promise<number> => main([...args, "--ledger", s.cfg.ledger, "--tasks-dir", s.cfg.tasksDir], env, (l) => log.push(l));
    assert.equal(await cli(["prereg", "--run", RUN, "--unit", "rule:sample", "--arms", "none,rig", "--tasks", ids.map((_, i) => `fx${i + 1}`).join(","), "--model", MODEL, "--seed", "3"]), 0);
    scenario(s.bin, { only: true, hub: false, lines: [assistant({ error: "403 Key limit exceeded" })] });
    assert.equal(await cli(["run", "--run", RUN, "-P", "1"]), 1);
    const trials = readLedger(s.cfg.ledger).filter((l): l is Trial => l.kind === "trial");
    assert.ok(trials.length >= 5 && trials.length < 16, `${trials.length} trials`);
    assert.ok(trials.every((t) => reason(t) === "infra-error"));
    assert.ok(log.some((l) => /stopped: 5 trials in a row ended in infra-error/.test(l)));
  });

  test("run reruns an infra-error cell once with replaces, writes parseable lines, and a second run adds nothing", async () => {
    const s = world(["acme__app-1", "acme__app-2"]);
    buildRegistry(s.source, s.cfg.tasksDir);
    const env = {
      ...process.env, RIG_EVAL_SWE_DIR: s.source, RIG_EVAL_ARTIFACTS: s.cfg.artifacts, RIG_EVAL_WORK: s.cfg.work, RIG_EVAL_SANDBOX: "0",
      RIG_EVAL_OMP: s.cfg.omp, RIG_EVAL_RIG: s.cfg.rig,
    };
    const log: string[] = [];
    const cli = (args: string[]): Promise<number> => main([...args, "--ledger", s.cfg.ledger, "--tasks-dir", s.cfg.tasksDir], env, (l) => log.push(l));
    assert.equal(await cli(["prereg", "--run", RUN, "--unit", "rule:sample", "--arms", "none,rig,placebo", "--tasks", "fx1,fx2", "--model", MODEL, "--seed", "3"]), 0);
    scenario(s.bin, { shell: 'case "$PWD" in */fx1-none-1/*|*/fx2-rig-*) exit 1 ;; esac' });
    assert.equal(await cli(["run", "--run", RUN, "-P", "3"]), 0);
    const trials = readLedger(s.cfg.ledger).filter((l): l is Trial => l.kind === "trial");
    const got = trials.map((t) => `${t.task}-${t.arm}-${t.trial}:${reason(t)}${t.replaces ? `<${t.replaces}` : ""}`).sort();
    assert.deepEqual(got, [
      "fx1-none-1:infra-error", "fx1-none-2:pass<1", "fx1-placebo-1:pass", "fx1-rig-1:pass",
      "fx2-none-1:pass", "fx2-placebo-1:pass", "fx2-rig-1:infra-error", "fx2-rig-2:infra-error<1",
    ]);
    assert.equal(await cli(["run", "--run", RUN, "-P", "3"]), 0);
    assert.equal(readLedger(s.cfg.ledger).filter((l) => l.kind === "trial").length, 8);
    assert.ok(log.includes("0 jobs"));
  });

  test("calibrate writes one calibration line per task from the none arm", async () => {
    const s = world(["acme__app-1"]);
    buildRegistry(s.source, s.cfg.tasksDir);
    scenario(s.bin, { shell: 'case "$PWD" in */fx1-none-3/*) printf "FIX=wrong\\n" > app.py ;; esac' });
    const env = { ...process.env, RIG_EVAL_SWE_DIR: s.source, RIG_EVAL_ARTIFACTS: s.cfg.artifacts, RIG_EVAL_WORK: s.cfg.work, RIG_EVAL_SANDBOX: "0", RIG_EVAL_OMP: s.cfg.omp };
    const code = await main(["calibrate", "--run", RUN, "--tasks", "fx1", "--trials", "3", "--model", MODEL, "--ledger", s.cfg.ledger, "--tasks-dir", s.cfg.tasksDir], env, () => {});
    assert.equal(code, 0);
    assert.deepEqual(readLedger(s.cfg.ledger), [{ schema: 2, kind: "calibration", task: "fx1", harness: "omp", model: MODEL, effort: "default", k: 2, n: 3, status: "ok" }]);
  });
});

describe("sandbox", () => {
  const paths = { box: "/w/r/c/box", readable: ["/s/venvs/x"], denyRead: ["/home", "/s", "/w"], writable: ["/dev"], proxyPort: 4321 };

  test("the profile denies the source and work roots, then allows the box and only metadata reads of the ancestors", () => {
    const p = sandboxProfile(paths);
    const at = (s: string): number => p.indexOf(s);
    assert.ok(at('(deny file-read* (subpath "/home") (subpath "/s") (subpath "/w"))') >= 0);
    assert.ok(at('(allow file-read* (subpath "/w/r/c/box") (subpath "/s/venvs/x"))') > at("(deny file-read*"));
    const meta = p.split("\n").find((l) => l.startsWith("(allow file-read-metadata")) ?? "";
    for (const a of ["/w/r/c", "/w/r", "/w", "/s/venvs", "/s", "/"]) assert.ok(meta.includes(`(literal "${a}")`), a);
    assert.ok(at('(allow file-write* (subpath "/w/r/c/box") (subpath "/dev"))') > at("(deny file-write*)"));
    assert.ok(at('(allow network-outbound (remote ip "localhost:4321"))') > at("(deny network-outbound)"));
    assert.ok(!sandboxProfile({ ...paths, denyRead: [] }).includes("(deny file-read*"), "no deny rule without paths");
  });

  test("a trial denies reads of the shared temp roots and of the home, and reads the omp dir only outside the home", () => {
    const s = world([]);
    const sb = trialSandbox(s.cfg, join(s.cfg.work, "r", "c", "box"), join(s.source, "venvs", "x"), 1);
    for (const t of TEMP_ROOTS) assert.ok(sb.denyRead.includes(t), t);
    assert.ok(sb.readable.includes(s.bin));
    assert.deepEqual(sb.writable, ["/dev"]);
    const underHome = trialSandbox({ ...s.cfg, omp: join(homedir(), "bin", "omp") }, join(s.cfg.work, "r", "c", "box"), join(s.source, "venvs", "x"), 1);
    assert.ok(!underHome.readable.some((r) => r.startsWith(realpathSync(homedir()))));
  });

  test("sandbox-exec with the trial profile shows nothing of /private/tmp or the per-user temp folder and keeps the box tmp", { skip: process.platform !== "darwin" || spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status !== 0 }, () => {
    const s = world([]);
    const box = join(s.cfg.work, RUN, "fx1-none-1", "box");
    mkdirSync(join(box, "tmp"), { recursive: true });
    const outside = mkdtempSync("/private/tmp/rig-sbx-");
    try {
      writeFileSync(join(outside, "events.jsonl"), "stale");
      writeFileSync(join(s.root, "stale.txt"), "stale");
      const userTemp = realpathSync(tmpdir());
      assert.ok(userTemp.startsWith("/private/var/folders/") || userTemp.startsWith("/private/tmp/"), userTemp);
      const profile = join(s.root, "p.sb");
      writeFileSync(profile, sandboxProfile(trialSandbox(s.cfg, box, join(s.source, "venvs", "x"), 1)));
      const sh = (cmd: string): { status: number | null; out: string } => {
        const r = spawnSync("sandbox-exec", ["-f", profile, "/bin/sh", "-c", cmd], { cwd: box, encoding: "utf8" });
        return { status: r.status, out: r.stdout };
      };
      assert.equal(sh(`printf ok > ${box}/tmp/a && cat ${box}/tmp/a`).out, "ok", "the box tmp works");
      assert.equal(sh("/bin/pwd").out.trim(), box, "getcwd works under the denied ancestors");
      for (const p of [join(outside, "events.jsonl"), join(s.root, "stale.txt"), `/System/Volumes/Data${outside}/events.jsonl`]) assert.notEqual(sh(`cat ${p}`).status, 0, p);
      for (const d of ["/private/tmp", "/tmp/", "/private/var/folders", userTemp, s.root, dirname(box)]) {
        const r = sh(`ls ${d}`);
        assert.ok(r.status !== 0 && r.out === "", `ls ${d} lists ${r.out}`);
      }
      assert.notEqual(sh(`touch ${outside}/x`).status, 0);
      assert.notEqual(sh(`touch ${userTemp}/rig-sbx-x`).status, 0);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("sandbox-exec with the profile blocks the graders and sibling trials and allows the box", { skip: spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status !== 0 }, () => {
    const s = world(["acme__app-1"]);
    const box = join(s.cfg.work, RUN, "fx1-none-1", "box");
    const sibling = join(s.cfg.work, RUN, "fx1-rig-1");
    mkdirSync(box, { recursive: true });
    mkdirSync(sibling, { recursive: true });
    writeFileSync(join(box, "mine.txt"), "mine");
    writeFileSync(join(sibling, "theirs.txt"), "theirs");
    const profile = join(s.root, "p.sb");
    writeFileSync(profile, sandboxProfile({ box, readable: [], denyRead: [s.source, s.cfg.work], writable: ["/dev"], proxyPort: 1 }));
    const sh = (cmd: string): number | null => spawnSync("sandbox-exec", ["-f", profile, "/bin/sh", "-c", cmd]).status;
    assert.equal(sh(`cat ${box}/mine.txt && touch ${box}/new.txt`), 0);
    assert.notEqual(sh(`cat ${s.source}/graders/acme__app-1/f2p.txt`), 0);
    assert.notEqual(sh(`cat ${sibling}/theirs.txt`), 0);
    assert.notEqual(sh(`touch ${sibling}/x`), 0);
  });

  test("under the trial profile, ps, pgrep and lsof show nothing of another trial, and the trial's own child stays visible", { skip: spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status !== 0 }, () => {
    const s = world([]);
    const box = join(s.cfg.work, RUN, "fx1-none-1", "box");
    mkdirSync(box, { recursive: true });
    const profile = join(s.root, "p.sb");
    writeFileSync(profile, sandboxProfile(trialSandbox(s.cfg, box, join(s.source, "venvs", "x"), 1)));
    // Another trial: a detached process with a marked command line, started the way the driver starts each trial.
    const other = spawn("/bin/sleep", ["61.0427"], { detached: true, stdio: "ignore" });
    try {
      const sh = (cmd: string): { status: number | null; out: string } => {
        const r = spawnSync("sandbox-exec", ["-f", profile, "/bin/sh", "-c", cmd], { cwd: box, encoding: "utf8" });
        return { status: r.status, out: r.stdout };
      };
      assert.equal(spawnSync("/usr/sbin/lsof", ["-p", String(other.pid)], { encoding: "utf8" }).stdout.includes("sleep"), true, "lsof sees it outside the sandbox");
      for (const cmd of ["/usr/bin/pgrep -lf 61.0427", "/bin/ps axww", `/usr/sbin/lsof -p ${other.pid}`, "/usr/bin/pkill -0 -f 61.0427"]) {
        const r = sh(cmd);
        assert.ok(!r.out.includes("61.0427") && !r.out.includes("sleep"), `${cmd} shows ${r.out}`);
      }
      assert.match(sh("/bin/sleep 5 & /usr/sbin/lsof -p $!; kill $!").out, /sleep/, "lsof sees the trial's own child");
    } finally {
      other.kill("SIGKILL");
    }
  });

  test("a venv that reaches its Python through a symlinked install dir runs under the trial profile", { skip: spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status !== 0 }, () => {
    const s = world(["acme__app-1"]);
    const py = join(s.source, "uv", "python");
    mkdirSync(join(py, "cpython-3.12.13", "bin"), { recursive: true });
    writeFileSync(join(py, "cpython-3.12.13", "bin", "python3.12"), "#!/bin/sh\necho py-ok\n");
    chmodSync(join(py, "cpython-3.12.13", "bin", "python3.12"), 0o755);
    symlinkSync("cpython-3.12.13", join(py, "cpython-3.12"));
    const venv = join(s.source, "venvs", "acme__app-1");
    mkdirSync(join(venv, "bin"), { recursive: true });
    symlinkSync(join(py, "cpython-3.12", "bin", "python3.12"), join(venv, "bin", "python"));
    writeFileSync(join(venv, "pyvenv.cfg"), `home = ${join(py, "cpython-3.12", "bin")}\n`);
    assert.deepEqual(pythonDirs(venv).sort(), [join(py, "cpython-3.12"), join(py, "cpython-3.12.13")]);
    const box = join(s.cfg.work, RUN, "fx1-none-1", "box");
    mkdirSync(box, { recursive: true });
    const profile = join(s.root, "p.sb");
    writeFileSync(profile, sandboxProfile(trialSandbox(s.cfg, box, venv, 1)));
    const run = spawnSync("sandbox-exec", ["-f", profile, join(venv, "bin", "python")], { encoding: "utf8" });
    assert.equal(run.stdout.trim(), "py-ok", run.stderr);
  });
});

describe("pendingJobs", () => {
  const model = { harness: "omp", model: "tencent/hy4-flash", effort: "default" };
  const pre = ledgerPrereg({ trials_per_task: 1, tasks: ["fx1", "fx2"], arms: ["none", "rig"] });
  const lines = [
    pre, ledgerTrial("none", "fx1", 1, "fail", { failure_class: "timeout" }), ledgerTrial("rig", "fx1", 1, "pass"),
    ledgerTrial("none", "fx2", 1, "invalid"), ledgerTrial("rig", "fx2", 1, "fail"),
  ];
  const keys = (j: { jobs: { task: string; arm: string; trial: number; replaces?: number }[] }): string[] => j.jobs.map((x) => `${x.task}-${x.arm}-${x.trial}${x.replaces ? `<${x.replaces}` : ""}`).sort();
  test("an infra-error is rerun and a timeout is not, unless retryTimeouts is set", () => {
    assert.deepEqual(keys(pendingJobs(lines, pre, model, ["none", "rig"], ["fx1", "fx2"])), ["fx2-none-2<1"]);
    assert.deepEqual(keys(pendingJobs(lines, pre, model, ["none", "rig"], ["fx1", "fx2"], true)), ["fx1-none-2<1", "fx2-none-2<1"]);
  });
  test("a timeout that already has a rerun gets no second one", () => {
    const done = [...lines, ledgerTrial("none", "fx1", 2, "pass", { replaces: 1, max_time_s: 900 })];
    assert.deepEqual(keys(pendingJobs(done, pre, model, ["none", "rig"], ["fx1", "fx2"], true)), ["fx2-none-2<1"]);
  });
});

describe("removeTree", () => {
  test("removes a tree that holds read-only folders", () => {
    const root = mkdtempSync(join(tmpdir(), "rig-rm-"));
    const deep = join(root, "a", "b");
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, "f"), "x");
    chmodSync(deep, 0o555);
    chmodSync(join(root, "a"), 0o555);
    removeTree(root);
    assert.equal(existsSync(root), false);
  });
  test("accepts a folder that does not exist", () => {
    removeTree(join(tmpdir(), "rig-rm-missing-folder"));
  });
});
