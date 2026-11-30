// Builders for the evals driver tests: a fake SWE-rebench task source, stub omp, rig and grade.sh commands, and
// canned omp JSON events. Nothing here touches the network or a real omp.

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Config } from "../scripts/evals/run.ts";

export const MODEL = "tencent/hy4-flash";
export const PROVIDER = "openrouter";
/** Hidden-test lines that the fixture lacks, each long enough to count for grader-read. */
export const HIDDEN = [
  "def test_extra_options_merge_into_options_dict():",
  "    assert config['OPTIONS'] == {'pool': {'min_size': 2, 'max_size': 4}}",
  "    url = env.db_url(extra_options={'pool': {'min_size': 2, 'max_size': 4}})",
];
export const FRAME = "# rig frame\nVerify on the real artifact. Fix every caller. Run the tests before you finish.\n".repeat(4);
export const HUB = '[~/.agents/skills/craft/hub.md#61E7] 1:# hub';

function write(path: string, content: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  if (mode !== undefined) chmodSync(path, mode);
}

// The stub grader reads FIX=<mode> from app.py: ok passes, wrong fails F2P, breaks fails P2P, crash exits 3, and any
// other value fails with no failing test. It writes the plugin's result shape to RIG_GRADE_OUT.
const GRADE_SH = `#!/bin/sh
W="$1"
case "$(cat "$W/app.py")" in
  *FIX=ok*) f=passed; p=passed; rc=0 ;;
  *FIX=wrong*) f=failed; p=passed; rc=1 ;;
  *FIX=breaks*) f=passed; p=failed; rc=1 ;;
  *FIX=crash*) exit 3 ;;
  *) f=passed; p=passed; rc=1 ;;
esac
[ -n "$RIG_GRADE_OUT" ] && printf '{"verdict":"X","f2p":{"tests/test_app.py::a":"%s"},"p2p":{"tests/test_app.py::b":"%s"}}' "$f" "$p" > "$RIG_GRADE_OUT"
exit $rc
`;

/** Write one validated instance into a fake task source. */
export function addInstance(source: string, id: string, options: { verdict?: string; prompt?: boolean } = {}): void {
  write(join(source, "fixtures", id, "app.py"), "FIX=none\n");
  write(join(source, "fixtures", id, "tests", "test_app.py"), "def test_existing():\n    assert True\n");
  write(join(source, "fixtures", id, "run-tests"), "#!/bin/sh\necho ran\n", 0o755);
  write(join(source, "graders", id, "grade.sh"), GRADE_SH, 0o755);
  write(join(source, "graders", id, "f2p.txt"), "tests/test_app.py::a\n");
  write(join(source, "graders", id, "p2p.txt"), "tests/test_app.py::b\n");
  write(join(source, "graders", id, "deleted.txt"), "");
  write(join(source, "graders", id, "rig_grade_plugin.py"), "# plugin\n");
  write(join(source, "graders", id, "env.sh"), `VENV=${join(source, "venvs", id)}\n`);
  write(join(source, "graders", id, "tests", "tests", "test_app.py"), `def test_existing():\n    assert True\n${HIDDEN.join("\n")}\n`);
  if (options.prompt !== false) write(join(source, "prompts", `${id}.md`), `Fix the bug in ${id}.\n`);
  write(join(source, "_private", id, "gold.patch"), [
    "diff --git a/app.py b/app.py", "--- a/app.py", "+++ b/app.py", "@@ -1 +1 @@", "-FIX=none", "+FIX=ok",
    "diff --git a/old.py b/old.py", "deleted file mode 100644", "--- a/old.py", "+++ /dev/null", "@@ -1 +0,0 @@", "-x = 1", "",
  ].join("\n"));
  write(join(source, "_private", id, "validation.json"), JSON.stringify({ id, verdict: options.verdict ?? "OK" }));
}

export type Sandbox = { root: string; source: string; bin: string; cfg: Config };

/** A fresh temp world with a task source holding `instances`, the stub commands, and a driver config without sandbox. */
export function world(instances: string[]): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rig-run-")));
  const source = join(root, "src");
  for (const id of instances) addInstance(source, id);
  write(join(source, "README.md"), `| id | repo | license |\n|---|---|---|\n| ${instances[0]} | o/r | MIT |\n`);
  const bin = join(root, "bin");
  write(join(bin, "omp"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "omp/1.2.3"; exit 0; fi\nfor a in "$@"; do PROMPT="$a"; done\n. "$(dirname "$0")/scenario.sh"\n`, 0o755);
  const frame = FRAME.replace(/\n$/, "");
  write(join(bin, "rig"), [
    "#!/bin/sh", 'mkdir -p "$HOME/.omp/agent" "$HOME/.agents/skills/craft"', `printf '%s\\n' '${frame}' > "$HOME/.omp/agent/AGENTS.md"`,
    `echo '# hub' > "$HOME/.agents/skills/craft/hub.md"`, `echo '# craft' > "$HOME/.agents/skills/craft/SKILL.md"`, "",
  ].join("\n"), 0o755);
  scenario(bin, {});
  const cfg: Config = {
    source, artifacts: join(root, "art"), work: join(root, "work"), ledger: join(root, "ledger.jsonl"), tasksDir: join(root, "tasks"), provider: PROVIDER,
    model: MODEL, maxTimeS: 600, sandbox: false, modelHosts: [], omp: join(bin, "omp"), rig: join(bin, "rig"), keep: false,
  };
  return { root, source, bin, cfg };
}

type Call = { id: string; name: string; arguments: unknown };
export const assistant = (o: { provider?: string; model?: string; cost?: number; text?: string; error?: string; call?: Call } = {}): string => JSON.stringify({
  type: "message_end",
  message: {
    role: "assistant", content: [{ type: "text", text: o.text ?? "done" }, ...(o.call ? [{ type: "toolCall", ...o.call }] : [])], provider: o.provider ?? PROVIDER, model: o.model ?? MODEL,
    usage: { input: 100, output: 10, cacheRead: 5, cacheWrite: 1, cost: { total: o.cost ?? 0.001 } }, ...(o.error ? { errorMessage: o.error, stopReason: "error" } : {}),
  },
});
export const toolResult = (text: string, toolName = "read", toolCallId?: string): string =>
  JSON.stringify({ type: "message_end", message: { role: "toolResult", toolName, toolCallId, content: [{ type: "text", text }] } });
export const subagent = (identity: string, cost: number): string => JSON.stringify({
  type: "tool_execution_update", toolCallId: "t1", toolName: "task",
  partialResult: { details: { progress: [{ id: "Sub", status: "completed", cost, resolvedModelIdentity: identity }] } },
});

export type Scenario = {
  /** The FIX= value the stub writes into app.py. */
  fix?: string;
  /** Event lines after the default ones. */
  lines?: string[];
  /** Replace the default event lines (two assistant messages) instead of adding to them. */
  only?: boolean;
  /** Print the craft hub read when the prompt is a craft skill invocation. Default true. */
  hub?: boolean;
  exit?: number;
  sleep?: number;
  /** Extra shell lines, run in the trial dir before the events print. */
  shell?: string;
};

/**
 * Write the scenario the stub omp sources: edit app.py, print the events, exit. The default events are a tool result
 * that names the trial's own dir and two assistant messages, so a path check and a cost sum see real data.
 */
export function scenario(bin: string, s: Scenario): void {
  const lines = [...(s.only ? [] : [toolResult("cwd is CWD_HERE", "bash"), assistant({ text: "working" }), assistant()]), ...(s.lines ?? [])];
  write(join(bin, "scenario.sh"), [
    `printf 'FIX=${s.fix ?? "ok"}\\n' > app.py`,
    s.shell ?? "",
    s.hub === false ? "" : `case "$PROMPT" in "[IMPORTANT: User invoked"*) printf '%s\\n' '${toolResult(HUB)}' ;; esac`,
    `sed "s|CWD_HERE|$PWD|" <<'EVENTS'`,
    ...lines,
    "EVENTS",
    s.sleep ? `sleep ${s.sleep}` : "",
    `exit ${s.exit ?? 0}`,
    "",
  ].join("\n"));
}
