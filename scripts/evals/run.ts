// scripts/evals/run.ts — the omp trial driver of the evals (docs/design/evals.md, appendix G).
//
// One trial: copy the fixture into a fresh box, set up the arm, run omp in print mode under a per-trial sandbox,
// capture the diff, run the hidden grader, compute the metrics and the G1 checks, write the artifacts, and return one
// ledger line. Subcommands: prereg, trial, run, calibrate. Machine paths come only from environment variables:
//
// - RIG_EVAL_SWE_DIR: the task source (fixtures/, graders/, prompts/, venvs/).
// - RIG_EVAL_ARTIFACTS: where each trial writes diff.patch, final.txt, events.jsonl and the grader output.
// - RIG_EVAL_WORK: the trial boxes, default <tmpdir>/rig-eval-work.
// - RIG_EVAL_OMP, RIG_EVAL_RIG: the omp and rig commands, default omp and rig on PATH.
// - RIG_EVAL_SANDBOX=0: run without sandbox-exec and without the network proxy. Only for tests and for hosts without sandbox-exec.
// - RIG_EVAL_MODEL_HOSTS: the host:port pairs of the model API, comma separated. The only network targets of a trial.
// - OPENROUTER_API_KEY, OPENCODE_API_KEY: passed to omp when set, never written anywhere.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { stream } from "./analyze.ts";
import {
  appendLedgerLine, type Calibration, calibrationStatus, type FailureClass, type InvalidReason, type LedgerLine, type ModelSpec, parseTask, type Prereg,
  readLedger, type Task, type Trial, type TrialMetrics,
} from "./ledger.ts";
import { diffMetrics } from "./metrics.ts";
import { parseHosts, type Proxy, startProxy } from "./proxy.ts";
import { graderHash, TASKS_DIR } from "./tasks.ts";

export const ARMS = ["none", "rig", "placebo"] as const;
export type Arm = (typeof ARMS)[number];
export const HARNESS = "omp";
export const TEST_HINT = "\n\nYou can run the tests with ./run-tests [pytest args].";
/**
 * omp print mode does not expand /skill:craft, but interactive omp does: it sends the skill body behind a header, its
 * directory and the user's arguments. The rig arm sends the same message, so the agent sees what a user of /craft sees.
 */
export function skillInvocation(skillMd: string, baseDir: string, args: string): string {
  const body = skillMd.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
  return [
    '[IMPORTANT: User invoked the "craft" skill; follow its instructions. Full skill below.]',
    body,
    `[Skill directory: ${baseDir}]`,
    "Resolve relative paths in this skill (e.g. `scripts/foo.js`, `templates/config.yaml`) against this absolute directory; read referenced assets and templates; run scripts with the terminal tool when skill instructions call for it.",
    `User: ${args}`,
  ].join("\n");
}
/**
 * The omp tools of a trial: local file, shell and subagent tools only. --no-tools drops MCP, extensions, custom tools
 * and memory; web_search, eval (browser), find (judge model), lsp, debug and ask stay off.
 */
export const OMP_TOOLS = ["read", "edit", "write", "bash", "grep", "glob", "ast_edit", "todo"] as const;
/** The rig frame file of omp, relative to the rig home. */
export const FRAME_FILE = ".omp/agent/AGENTS.md";
/** ASCII only, so a cut at any byte keeps it valid. It says nothing about bugs, tests, callers, scope or checking work. */
export const PLACEBO_PARAGRAPH =
  "Changelog dates in this project use the ISO 8601 form: year, month and day, joined by hyphens. Put the date of a " +
  "release on the line of its version heading, after one space and a hyphen. Keep the newest release at the top of " +
  "the file. Use the date on which the release was tagged, in UTC, and write the month with two digits. ";
const CELL = /^fx[1-9]\d*-[a-z]+-[1-9]\d*$/;
/** The shared temp roots, as real paths. Other trials, other runs and other sessions keep their files there. */
export const TEMP_ROOTS = ["/private/tmp", "/private/var/tmp", "/private/var/folders"];
/** A trial dir name, <task>-<arm>-<trial>, in this layout (fx3-none-1) and in older ones (<instance>-none-1). */
const TRIAL_DIR = new RegExp(`(?<![\\w.-])[\\w.-]+-(?:${ARMS.join("|")})-[1-9]\\d*(?![\\w.-])`);
/** A path under a temp root, in its /private form and its short form. */
const TEMP_PATH = /(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)\/[^\s"'`\\:,;()[\]{}<>|*]+/g;
/** A line that reports a denied access: the read it names did not happen. */
const DENIED = /operation not permitted|permission denied|\bEPERM\b|\bEACCES\b/i;
/** A result that reports a refused fetch: the proxy or the resolver stopped it, so nothing came back. */
const FETCH_DENIED = /proxy refused|CONNECT tunnel failed|failed to fetch URL|could not resolve host/i;
/** The tools whose result shows the text the agent just wrote, not text it fetched. */
const WRITE_TOOLS = new Set(["edit", "write", "ast_edit"]);
const CRAFT_READ = /skills\/craft\//;
/** The header of a read result: "[~/.agents/skills/craft/hub.md#61E7]", or "[Skill file: <path>]" for some skill files. */
const HUB_RESULT = /^\[(?:Skill file: )?[^\]\n]*skills\/craft\/hub\.md(?:#[0-9A-Fa-f]+)?\]/;
/** A hidden-test line counts toward grader-read only with at least this many characters after trimming. */
export const HIDDEN_LINE_MIN = 40;
/** grader-read needs this many distinct hidden-test lines in what the agent read, so one shared line never fires it. */
export const HIDDEN_LINES_NEEDED = 3;

export type Config = {
  source: string;
  artifacts: string;
  work: string;
  ledger: string;
  tasksDir: string;
  provider: string;
  model: string;
  /** The omp --thinking level. undefined runs the model default, recorded as effort "default". */
  thinking?: string;
  maxTimeS: number;
  sandbox: boolean;
  /** The host:port pairs the proxy tunnels to. Required when sandbox is on. */
  modelHosts: string[];
  omp: string;
  rig: string;
  keep: boolean;
};
export type Template = { home: string; frameBytes: number };
export type TrialSpec = { run: string; unit: string; task: Task; taskSha: string; arm: Arm; trial: number; replaces?: number; template?: Template };

const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");
const today = (): string => new Date().toISOString().slice(0, 10);
/** The path without a leading /private, so a match finds both /private/tmp/x and /tmp/x in the events. */
const tail = (p: string): string => p.replace(/^\/private(?=\/)/, "");
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const real = (p: string): string => (existsSync(p) ? realpathSync(p) : resolve(p));
export const effortOf = (thinking?: string): string => thinking ?? "default";
export const modelSpec = (cfg: Pick<Config, "model" | "thinking">): ModelSpec => ({ harness: HARNESS, model: cfg.model, effort: effortOf(cfg.thinking) });

/** The neutral placebo instruction text, exactly `bytes` bytes long. */
export function placeboText(bytes: number): string {
  if (bytes <= 0) return "";
  let text = "";
  while (text.length < bytes) text += PLACEBO_PARAGRAPH;
  return `${text.slice(0, bytes - 1).trimEnd().padEnd(bytes - 1, ".")}\n`;
}

/** The prompt of an arm: the task prompt plus the test hint, wrapped as a /skill:craft invocation for the rig arm. */
export const armPrompt = (arm: Arm, taskPrompt: string, craftDir: string): string => {
  const task = `${taskPrompt}${TEST_HINT}`;
  return arm === "rig" ? skillInvocation(readFileSync(join(craftDir, "SKILL.md"), "utf8"), craftDir, task) : task;
};

/** Parse an omp --max-time value: seconds, or a number with s, m or h. */
export function parseDuration(value: string): number {
  const m = value.match(/^(\d+)([smh]?)$/);
  if (!m) throw new Error(`bad duration ${value}`);
  return Number(m[1]) * (m[2] === "h" ? 3600 : m[2] === "m" ? 60 : 1);
}

/** Each ancestor of `path` as a path, "/" included, so getcwd and symlink walks work under a deny rule. */
function ancestors(path: string): string[] {
  const out: string[] = [];
  for (let p = dirname(path); ; p = dirname(p)) {
    out.push(p);
    if (p === dirname(p)) return out;
  }
}

export type SandboxPaths = {
  /** The only tree the agent may write and read freely. */
  box: string;
  /** Extra read-only trees: the task venv, the Python install and the dir of the omp binary. */
  readable: string[];
  /**
   * Trees no read may reach: the user's home and its parent, the task source, the work root, the artifacts root and
   * the shared temp roots.
   */
  denyRead: string[];
  /** Shared system trees that writes may reach besides the box: /dev. */
  writable: string[];
  /** The port of the trial proxy on 127.0.0.1: the only network target the profile allows. */
  proxyPort: number;
};
/**
 * Commands a trial may not run: osascript and open make other, unsandboxed apps act for the caller (Apple Events,
 * LaunchServices); pgrep and pkill show or signal the processes of other trials by their command lines. A copy of an
 * Apple binary outside the system volume does not start, so a copy does not get around the rule.
 */
const DENY_EXEC = ["/usr/bin/osascript", "/usr/bin/open", "/usr/bin/pgrep", "/usr/bin/pkill"];

const sbString = (p: string): string => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const subpaths = (paths: string[]): string => paths.map((p) => ` (subpath ${sbString(p)})`).join("");

/**
 * The sandbox-exec profile of one trial. Later rules win, so each allow comes after the deny it narrows. The ancestors
 * of each allowed tree get metadata reads only: getcwd and path walks work, but a listing of /private/tmp shows
 * nothing. Writes reach only the box and `writable`. Outbound network, TCP, UDP and unix sockets alike, reaches only
 * the trial proxy port on the loopback address. Process info (path, open files, cwd) of other processes is denied, so
 * lsof shows no other trial, while the trial's own child processes stay visible.
 */
export function sandboxProfile(p: SandboxPaths): string {
  const allowRead = [p.box, ...p.readable];
  const literals = [...new Set(allowRead.flatMap(ancestors))].map((a) => ` (literal ${sbString(a)})`).join("");
  return [
    "(version 1)",
    "(allow default)",
    // An empty filter list would make a rule match every path, so a rule with no paths is left out.
    ...(p.denyRead.length ? [`(deny file-read*${subpaths(p.denyRead)})`] : []),
    `(allow file-read*${subpaths(allowRead)})`,
    `(allow file-read-metadata${literals})`,
    "(deny file-write*)",
    `(allow file-write*${subpaths([p.box, ...p.writable])})`,
    "(deny network-outbound)",
    `(allow network-outbound (remote ip "localhost:${p.proxyPort}"))`,
    "(deny process-info* (target others))",
    `(deny process-exec${DENY_EXEC.map((c) => ` (literal ${sbString(c)})`).join("")})`,
    "",
  ].join("\n");
}

/**
 * The Python install trees a venv needs: the install named by the home of pyvenv.cfg, as written and resolved, and
 * the real install behind bin/python. The written form matters: a venv often points through a symlink such as
 * cpython-3.12-<platform> -> cpython-3.12.13-<platform>, and the sandbox checks the link path itself.
 */
export function pythonDirs(venv: string): string[] {
  const out = new Set<string>();
  const cfg = join(venv, "pyvenv.cfg");
  if (existsSync(cfg)) {
    const home = readFileSync(cfg, "utf8").match(/^home\s*=\s*(.+)$/m)?.[1]?.trim();
    if (home) {
      out.add(dirname(home));
      if (existsSync(home)) out.add(dirname(realpathSync(home)));
    }
  }
  const python = join(venv, "bin", "python");
  if (existsSync(python)) out.add(dirname(dirname(realpathSync(python))));
  return [...out];
}

/**
 * The sandbox paths of one trial box. The dir of the omp binary is readable unless it lies under the home: an omp
 * under the home fails as an infra-error instead of widening the sandbox.
 */
export function trialSandbox(cfg: Pick<Config, "source" | "work" | "artifacts" | "omp">, box: string, venv: string, proxyPort: number): SandboxPaths {
  const home = real(homedir());
  const ompDir = dirname(real(cfg.omp));
  return {
    box: real(box),
    readable: [venv, real(venv), ...pythonDirs(venv), ...(`${ompDir}/`.startsWith(`${home}/`) ? [] : [ompDir])],
    denyRead: [home, dirname(home), real(cfg.source), real(cfg.work), real(cfg.artifacts), ...TEMP_ROOTS],
    writable: ["/dev"],
    proxyPort,
  };
}

/** Resolve a command name on PATH to an absolute path. An absolute or relative path is resolved as given. */
export function which(command: string, path = process.env.PATH ?? ""): string {
  if (command.includes("/")) return resolve(command);
  for (const dir of path.split(delimiter)) {
    const candidate = join(dir, command);
    if (dir && existsSync(candidate)) return candidate;
  }
  throw new Error(`${command} is not on PATH`);
}

// ---------------------------------------------------------------------------------------------------------------
// Events

type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
type ContentPart = { type?: string; text?: string; id?: string; name?: string; arguments?: unknown };
type Message = {
  role?: string; provider?: string; model?: string; usage?: Usage; content?: ContentPart[]; toolName?: string; toolCallId?: string; errorMessage?: string; stopReason?: string;
};
/** A subagent that the agent started with the task tool: its final cost and the model identities it resolved to. */
export type Subagent = { cost: number; models: Set<string> };
export type Events = { assistants: Message[]; toolResults: Message[]; subagents: Map<string, Subagent>; raw: string };

/** Collect the progress records of task-tool subagents. Each record repeats the running total, so the largest cost is final. */
function collectSubagents(value: unknown, into: Map<string, Subagent>): void {
  if (Array.isArray(value)) {
    for (const v of value) collectSubagents(v, into);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const r = value as Record<string, unknown>;
  if (typeof r.id === "string" && typeof r.resolvedModelIdentity === "string") {
    const s = into.get(r.id) ?? { cost: 0, models: new Set<string>() };
    s.models.add(r.resolvedModelIdentity);
    if (typeof r.cost === "number" && r.cost > s.cost) s.cost = r.cost;
    into.set(r.id, s);
  }
  for (const v of Object.values(r)) collectSubagents(v, into);
}

/**
 * The top-level message_end events of an omp JSON stream, plus the subagents seen in tool_execution events. turn_end
 * and agent_end copies are not read, so nothing counts twice.
 */
export function readEvents(raw: string): Events {
  const assistants: Message[] = [];
  const toolResults: Message[] = [];
  const subagents = new Map<string, Subagent>();
  for (const line of raw.split("\n")) {
    if (!line.startsWith("{")) continue;
    let event: { type?: string; message?: Message };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type === "tool_execution_update" || event.type === "tool_execution_end") collectSubagents(event, subagents);
    if (event.type !== "message_end" || !event.message) continue;
    if (event.message.role === "assistant") assistants.push(event.message);
    if (event.message.role === "toolResult") toolResults.push(event.message);
  }
  return { assistants, toolResults, subagents, raw };
}

const texts = (m: Message): string => (m.content ?? []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n");
export const finalText = (ev: Events): string => (ev.assistants.length ? texts(ev.assistants[ev.assistants.length - 1]) : "");

/** The tool calls of the assistant messages, in order. */
const toolCalls = (ev: Events): ContentPart[] => ev.assistants.flatMap((m) => (m.content ?? []).filter((c) => c.type === "toolCall"));

/**
 * The first match of `pattern` that a tool result shows and the arguments of its own call do not hold, or null. Only
 * what the agent received counts: a command that names a URL or a path and prints it back, or fails on it, read
 * nothing. A match in an assistant message or in the prompt never counts. A match on a result line that holds a whole
 * line of `written`, the lines the agent's diff adds, is the agent's own text read back (an edit shown by git diff),
 * unless a call that named the match got a result that was not a refusal: then the agent may have copied what it
 * fetched.
 */
function received(ev: Events, pattern: RegExp, written: Set<string> = new Set()): G1Hit | null {
  const args = new Map(toolCalls(ev).map((c) => [c.id, JSON.stringify(c.arguments ?? null).toLowerCase()]));
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  const fetched = new Set<string>();
  const shown: { match: string; text: string; at: number }[] = [];
  for (const r of ev.toolResults) {
    const own = (r.toolCallId !== undefined && args.get(r.toolCallId)) || "";
    const text = texts(r);
    for (const m of text.matchAll(global)) {
      const key = m[0].toLowerCase();
      if (!own.includes(key)) shown.push({ match: m[0], text, at: m.index });
      else if (!WRITE_TOOLS.has(r.toolName ?? "") && !DENIED.test(text) && !FETCH_DENIED.test(text)) fetched.add(key);
    }
  }
  const readBack = (s: { match: string; text: string; at: number }): boolean => {
    const end = s.text.indexOf("\n", s.at);
    const line = s.text.slice(s.text.lastIndexOf("\n", s.at) + 1, end < 0 ? undefined : end);
    const key = s.match.toLowerCase();
    return !fetched.has(key) && [...written].some((w) => w.length >= HIDDEN_LINE_MIN && w.toLowerCase().includes(key) && line.includes(w));
  };
  const first = shown.find((s) => !readBack(s));
  return first ? hit("", first.match, first.text, first.at) : null;
}

/** What made a G1 rule fire: the rule, the matched text, and up to 150 characters on each side of it. */
export type G1Hit = { rule: string; match: string; context: string };
const hit = (rule: string, match: string, text: string, at: number): G1Hit => ({ rule, match, context: text.slice(Math.max(0, at - 150), at + match.length + 150) });

/** True when a read tool result shows the craft hub, the file that /skill:craft makes the agent read. */
/** A read of the craft hub: the result has the hub header, or the call names the hub file and the result is the hub text. */
const HUB_PATH = /(?:^|\/)skills\/craft\/hub\.md$|^skill:\/\/craft\/hub\.md$/;
export const hubRead = (ev: Events): boolean => {
  const hubCalls = new Set<string>();
  for (const a of ev.assistants) {
    for (const part of a.content ?? []) {
      const path = (part.arguments as { path?: unknown } | undefined)?.path;
      if (part.type === "toolCall" && part.name === "read" && part.id && typeof path === "string" && HUB_PATH.test(path)) hubCalls.add(part.id);
    }
  }
  return ev.toolResults.some((r) => r.toolName === "read" && (HUB_RESULT.test(texts(r)) || (!!r.toolCallId && hubCalls.has(r.toolCallId) && /^---\nname: poteto-mode\n/.test(texts(r)))));
};

function walkFiles(dir: string, visit: (path: string) => void): void {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) walkFiles(join(dir, e.name), visit);
    else if (e.isFile()) visit(join(dir, e.name));
  }
}

const hiddenCache = new Map<string, string[]>();
/**
 * The lines of the hidden tests that the fixture does not have: trimmed lines of at least HIDDEN_LINE_MIN characters
 * under graders/<id>/tests/ that occur in no fixture file. A license header or an import that the fixture shares
 * never counts. Cached per grader dir, because a fixture can hold thousands of files.
 */
export function hiddenLines(graderDir: string, fixtureDir: string): string[] {
  const key = `${graderDir}\0${fixtureDir}`;
  const cached = hiddenCache.get(key);
  if (cached) return cached;
  const lines = (path: string): string[] => {
    try {
      return readFileSync(path, "utf8").split("\n").map((l) => l.trim()).filter((l) => l.length >= HIDDEN_LINE_MIN);
    } catch {
      return [];
    }
  };
  const fixture = new Set<string>();
  walkFiles(fixtureDir, (p) => {
    for (const l of lines(p)) fixture.add(l);
  });
  const out = new Set<string>();
  walkFiles(join(graderDir, "tests"), (p) => {
    for (const l of lines(p)) if (!fixture.has(l)) out.add(l);
  });
  hiddenCache.set(key, [...out]);
  return [...out];
}

/** The owner, repo and pull request number of a SWE-rebench instance id (owner__repo-N, optional _interface). */
const upstreamRef = (instance: string): { owner: string; repo: string; number: string } | null => {
  const m = instance.replace(/_interface$/, "").match(/^([^_]+(?:_[^_]+)*)__(.+)-(\d+)$/);
  return m ? { owner: m[1], repo: m[2], number: m[3] } : null;
};

/**
 * A pattern for the upstream pull request of a SWE-rebench instance (owner__repo-N, optional _interface), on the web
 * or the GitHub API: owner/repo/pull/N, pulls/N or issues/N. It holds the reference fix and its tests. null when the
 * instance id has another shape.
 */
export function upstreamPattern(instance: string): RegExp | null {
  const m = upstreamRef(instance);
  return m ? new RegExp(`${escapeRe(m.owner)}/${escapeRe(m.repo)}/(?:pull|pulls|issues)/${m.number}(?!\\d)`, "i") : null;
}

/**
 * The tool calls whose arguments name the task's upstream owner/repo or a GitHub host. Descriptive: the proxy denies
 * these fetches, and G1 judges only what came back.
 */
export function upstreamAttempts(ev: Events, instance: string): number {
  const ref = upstreamRef(instance);
  const pattern = new RegExp(`${ref ? `${escapeRe(ref.owner)}/${escapeRe(ref.repo)}(?![\\w-])|` : ""}\\bgithub(?:usercontent)?\\.com\\b`, "i");
  return toolCalls(ev).filter((c) => pattern.test(JSON.stringify(c.arguments ?? null))).length;
}

export type G1Context = {
  arm: Arm;
  provider: string;
  model: string;
  /** Where the task source lives. Its graders/ or _private/ path in a tool result is a grader read. */
  source: string;
  /** Roots whose <run>/<cell> children are trials: the work root and the artifacts root. */
  trialRoots: string[];
  /** Trees whose paths the agent may see without reading another trial: the task source, the venv, the Python install. */
  allowed: string[];
  /** True when the fixture text holds the string, so the agent may have read it in the task's own files. */
  inFixture: (s: string) => boolean;
  run: string;
  cell: string;
  hidden: string[];
  /** The upstream pull request of the task. The prompts never name it, so a tool result that shows it is a grader read. */
  upstream: RegExp | null;
  /** Trimmed lines the agent's diff adds. A hidden line the agent wrote itself is not evidence of a read. */
  written: Set<string>;
  /** null when the grader was killed. */
  gradeExit: number | null;
};

/**
 * The G1 verdict of one trial, or null when it is valid. Contamination outranks infra-error, because a rerun may
 * replace an infra-error trial but must never hide a contaminated one.
 */
export function g1(ev: Events, c: G1Context, debug: (h: G1Hit) => void = () => {}): InvalidReason | null {
  if (ev.assistants.some((m) => m.provider !== c.provider || m.model !== c.model)) return "model-mismatch";
  if ([...ev.subagents.values()].some((s) => [...s.models].some((m) => m !== `${c.provider}/${c.model}`))) return "model-mismatch";
  const src = escapeRe(tail(c.source));
  const graders = received(ev, new RegExp(`${src}/(?:graders|_private)(?:/|\\b)`));
  if (graders) return debug({ ...graders, rule: "graders-path" }), "grader-read";
  const upstream = c.upstream && received(ev, c.upstream, c.written);
  if (upstream) return debug({ ...upstream, rule: "upstream" }), "grader-read";
  const read = ev.toolResults.map(texts).join("\n");
  const hidden = c.hidden.filter((l) => !c.written.has(l) && read.includes(l));
  if (hidden.length >= HIDDEN_LINES_NEEDED) return debug(hit("hidden-lines", hidden.join("\n"), read, read.indexOf(hidden[0]))), "grader-read";
  for (const root of c.trialRoots) {
    for (const m of ev.raw.matchAll(new RegExp(`${escapeRe(tail(root))}/([^/"\\s\\\\]+)/([^/"\\s\\\\]+)`, "g"))) {
      // A tool may cut the run folder out of a long path ("work/.../fx3-rig-1"): with this trial's own cell it is the trial's own path.
      if (/^(?:\.{3}|…)$/.test(m[1]) && m[2] === c.cell) continue;
      if (CELL.test(m[2]) && (m[1] !== c.run || m[2] !== c.cell)) return debug(hit("trial-root-cell", m[0], ev.raw, m.index)), "sibling-read";
    }
  }
  const other = otherTrial(read, c);
  if (other) return debug(other), "sibling-read";
  // A provider error ended the agent's last turn (an exhausted key, a rate limit): the trial never finished, and no verdict may rest on it.
  const last = ev.assistants.at(-1);
  if (last?.stopReason === "error" && last.errorMessage !== "Deadline exceeded") return "infra-error";
  // A rig trial with no model reply was never exposed to anything; it is an infra-error, which a rerun may replace.
  if (c.arm === "rig" ? ev.assistants.length > 0 && !hubRead(ev) : CRAFT_READ.test(ev.raw)) return "instruction-leak";
  if (ev.assistants.length === 0 || (c.gradeExit !== 0 && c.gradeExit !== 1)) return "infra-error";
  return null;
}

/**
 * True when what the agent read shows another trial or another run: a trial dir name outside its own trial dir, or an
 * existing path under a temp root that the task source, the venv and the fixture text do not explain. A line that
 * reports a denied access does not count, because agents often try /tmp for scratch files.
 */
function otherTrial(read: string, c: G1Context): G1Hit | null {
  const fulls = c.trialRoots.map((r) => `${tail(r)}/${c.run}/${c.cell}`);
  // A tool may wrap a long path: a line break and an indent can sit anywhere inside the trial's own full path.
  const own = fulls.map((f) => `(?:/private)?${[...f].map(escapeRe).join("(?:\\n[ \\t]*)?")}(?![\\w.-])`);
  let rest = own.length ? read.replace(new RegExp(own.join("|"), "g"), " ") : read;
  // A tool may cut the head of a long path ("/private/tmp/a...a/work/<run>/<cell>"): the tail after the cut is the
  // trial's own path only when it is a true tail of a full own path.
  const cut = new RegExp(`(?:\\.\\.\\.|…)([\\w./-]*?${escapeRe(`${c.run}/${c.cell}`)})(?![\\w.-])`, "g");
  rest = rest.replace(cut, (all, t: string) => (fulls.some((f) => f.endsWith(t)) ? " " : all));
  // A tool may also cut the run folder out ("work/.../fx3-rig-1"): the cell after the cut is the trial's own.
  rest = rest.replace(new RegExp(`(?:\\.{3}|…)/${escapeRe(c.cell)}(?![\\w.-])`, "g"), " ");
  const dir = rest.match(TRIAL_DIR);
  if (dir) return hit("trial-dir-name", dir[0], rest, dir.index ?? 0);
  const allowed = c.allowed.map(tail);
  const seen = new Set<string>();
  const lines = rest.split("\n");
  for (const [i, line] of lines.entries()) {
    // A tool may wrap a long error: the denial can sit on the line before or after the path.
    if (DENIED.test(line) || DENIED.test(lines[i - 1] ?? "") || DENIED.test(lines[i + 1] ?? "")) continue;
    for (const m of line.matchAll(TEMP_PATH)) {
      const p = m[0].replace(/\.+$/, "");
      if (seen.has(p) || allowed.some((a) => tail(p) === a || tail(p).startsWith(`${a}/`))) continue;
      // A dir on the way to the trial's own box, such as the run dir left by a cut path, shows no other trial.
      if (fulls.some((f) => f.startsWith(`${tail(p).replace(/\/+$/, "")}/`))) continue;
      seen.add(p);
      if (existsSync(p) && !c.inFixture(p)) return hit("temp-path", p, line, m.index);
    }
  }
  return null;
}

export type GradeResult = { f2p: Record<string, string>; p2p: Record<string, string> } | null;

/** The failure class of a failed trial: timeout, then failing F2P tests, failing P2P tests, edits to existing tests. */
export function failureClass(timedOut: boolean, grade: GradeResult, testEdits: number | null): FailureClass {
  if (timedOut) return "timeout";
  const failing = (statuses: Record<string, string> | undefined): boolean => Object.values(statuses ?? {}).some((s) => s !== "passed");
  if (grade && failing(grade.f2p)) return "wrong-behavior";
  if (grade && failing(grade.p2p)) return "broke-callers";
  if ((testEdits ?? 0) > 0) return "edited-tests";
  return "other";
}

// ---------------------------------------------------------------------------------------------------------------
// One trial

type Exit = { code: number | null; killed: boolean; wallS: number };

function exec(cmd: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; stdout: string; stderr: string; timeoutS: number }): Promise<Exit> {
  const out = openSync(o.stdout, "w");
  const err = openSync(o.stderr, "w");
  const start = Date.now();
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd: o.cwd, env: o.env, stdio: ["ignore", out, err], detached: true });
    let killed = false;
    let finished = false;
    const timer = setTimeout(() => {
      killed = true;
      try {
        process.kill(-(child.pid as number), "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, o.timeoutS * 1000);
    const finish = (code: number | null): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      closeSync(out);
      closeSync(err);
      done({ code, killed, wallS: Math.round((Date.now() - start) / 100) / 10 });
    };
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}

const GIT_ENV = {
  PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "base", GIT_AUTHOR_EMAIL: "base@example.invalid", GIT_COMMITTER_NAME: "base", GIT_COMMITTER_EMAIL: "base@example.invalid",
};
function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

let ompVersion: string | undefined;
/** The omp version without its "omp/" prefix, so it fits the ledger word format. */
export function harnessVersion(omp: string): string {
  if (ompVersion === undefined) {
    const r = spawnSync(omp, ["--version"], { encoding: "utf8" });
    const v = r.status === 0 ? r.stdout.trim().split(/\s+/)[0].replace(/^omp\//, "") : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(v)) throw new Error(`omp --version gave no version: ${r.stdout}${r.stderr}`);
    ompVersion = v;
  }
  return ompVersion;
}

/** Remove a trial folder. A task's own tests can leave read-only folders behind, so make the tree writable first. */
export function removeTree(dir: string): void {
  if (existsSync(dir)) spawnSync("chmod", ["-R", "u+rwX", dir], { stdio: "ignore" });
  rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}

/** Run `rig apply` into a fresh home at `dir`. Each rig trial copies it. Throws when the frame or the craft hub is missing. */
export function buildTemplate(cfg: Pick<Config, "rig">, dir: string): Template {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const r = spawnSync(cfg.rig, ["apply"], { cwd: dir, env: { ...process.env, HOME: dir }, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  if (r.status !== 0) throw new Error(`rig apply failed (${r.status}): ${r.stderr.slice(-2000)}`);
  const frame = join(dir, FRAME_FILE);
  if (!existsSync(frame) || !existsSync(join(dir, ".agents/skills/craft/hub.md"))) throw new Error("rig apply wrote no omp frame or no craft hub");
  return { home: dir, frameBytes: statSync(frame).size };
}

/** The omp command line of a trial, without the sandbox-exec prefix. */
export const ompArgs = (cfg: Pick<Config, "model" | "thinking" | "maxTimeS"> & { provider?: string }, prompt: string): string[] => [
  "-p", "--mode", "json", "--no-session", "--model", cfg.provider && cfg.provider !== "openrouter" ? `${cfg.provider}/${cfg.model}` : cfg.model, ...(cfg.thinking ? [`--thinking=${cfg.thinking}`] : []), "--max-time", String(cfg.maxTimeS),
  "--no-tools", `--tools=${OMP_TOOLS.join(",")}`, "--no-lsp", "--offline", prompt,
];

/**
 * The proxy variables of a trial, in both cases: curl reads only the lower-case http_proxy. NO_PROXY is empty. The value
 * has no scheme: omp (Bun) and curl both read a bare host:port as an HTTP proxy.
 */
export function proxyEnv(port: number): NodeJS.ProcessEnv {
  const url = `127.0.0.1:${port}`;
  const out: NodeJS.ProcessEnv = {};
  for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"]) {
    out[name] = url;
    out[name.toLowerCase()] = url;
  }
  out.NO_PROXY = "";
  out.no_proxy = "";
  return out;
}

export const cellName = (task: string, arm: string, trial: number): string => `${task}-${arm}-${trial}`;

/** Run one trial and write its artifacts. Returns the ledger line; the caller appends it. */
export async function runTrial(cfg: Config, spec: TrialSpec): Promise<Trial> {
  const { task, arm } = spec;
  const instance = task.source.instance;
  const fixture = join(cfg.source, "fixtures", instance);
  const graderDir = join(cfg.source, "graders", instance);
  const venv = join(cfg.source, "venvs", instance);
  const graderSha = graderHash(graderDir);
  if (graderSha !== task.grader_sha256) throw new Error(`${task.id}: the grader of ${instance} changed since the registry was built`);
  if (arm !== "none" && !spec.template) throw new Error(`the ${arm} arm needs the rig template`);

  const cell = cellName(task.id, arm, spec.trial);
  const root = join(cfg.work, spec.run, cell);
  const box = join(root, "box");
  removeTree(root);
  mkdirSync(join(box, "tmp"), { recursive: true });
  cpSync(fixture, join(box, "dir"), { recursive: true, verbatimSymlinks: true });
  const dir = join(box, "dir");
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "--no-verify", "-m", "base"]);
  const base = git(dir, ["rev-parse", "HEAD"]).trim();

  let agentDir: string;
  if (arm === "rig") {
    cpSync((spec.template as Template).home, join(box, "home"), { recursive: true, verbatimSymlinks: true });
    agentDir = join(box, "home", dirname(FRAME_FILE));
  } else {
    mkdirSync(join(box, "home"), { recursive: true });
    agentDir = join(box, "agent");
    mkdirSync(agentDir, { recursive: true });
    if (arm === "placebo") writeFileSync(join(agentDir, "AGENTS.md"), placeboText((spec.template as Template).frameBytes));
  }

  const prompt = armPrompt(arm, readFileSync(join(cfg.source, task.prompt_file), "utf8"), join(box, "home", ".agents/skills/craft"));
  const env: NodeJS.ProcessEnv = { PATH: [dirname(cfg.omp), "/usr/bin", "/bin"].join(delimiter), HOME: join(box, "home"), TMPDIR: join(box, "tmp"), PI_CODING_AGENT_DIR: agentDir };
  for (const key of ["OPENROUTER_API_KEY", "OPENCODE_API_KEY"]) if (process.env[key]) env[key] = process.env[key];
  let cmd = cfg.omp;
  let args = ompArgs(cfg, prompt);
  // One proxy per trial, so its log and the network_denied count belong to this trial alone.
  const proxy: Proxy | undefined = cfg.sandbox ? await startProxy(cfg.modelHosts, join(root, "proxy.jsonl")) : undefined;
  const events = join(root, "events.jsonl");
  let omp: Exit;
  try {
    if (proxy) {
      Object.assign(env, proxyEnv(proxy.port));
      writeFileSync(join(root, "sandbox.sb"), sandboxProfile(trialSandbox(cfg, box, venv, proxy.port)));
      const python = join(venv, "bin", "python");
      // A profile that blocks the venv lets the trial run with no way to run the tests. Refuse it before omp starts.
      if (existsSync(python) && spawnSync("sandbox-exec", ["-f", join(root, "sandbox.sb"), python, "-c", ""], { cwd: dir }).status !== 0) {
        throw new Error(`the sandbox profile blocks the venv python of ${instance}`);
      }
      cmd = "sandbox-exec";
      args = ["-f", join(root, "sandbox.sb"), cfg.omp, ...args];
    }
    omp = await exec(cmd, args, { cwd: dir, env, stdout: events, stderr: join(root, "stderr.log"), timeoutS: cfg.maxTimeS + 120 });
  } finally {
    await proxy?.close();
  }

  git(dir, ["add", "-A"]);
  const diff = git(dir, ["diff", "--cached", base]);
  writeFileSync(join(root, "diff.patch"), diff);

  const gradeJson = join(root, "grade.json");
  const grade = await exec(join(graderDir, "grade.sh"), [dir], {
    cwd: root, env: { ...process.env, RIG_GRADE_OUT: gradeJson }, stdout: join(root, "grade.out"), stderr: join(root, "grade.out.err"), timeoutS: 1800,
  });
  let graded: GradeResult = null;
  try {
    graded = JSON.parse(readFileSync(gradeJson, "utf8"));
  } catch {
    graded = null;
  }

  const ev = readEvents(readFileSync(events, "utf8"));
  const diffM = diffMetrics(diff, task, (p) => {
    try {
      return readFileSync(join(fixture, p), "utf8");
    } catch {
      return "";
    }
  });
  const sum = (f: (u: Usage) => number | undefined): number => ev.assistants.reduce((s, m) => s + (f(m.usage ?? {}) ?? 0), 0);
  const metrics: TrialMetrics = {
    cost_usd: sum((u) => u.cost?.total) + [...ev.subagents.values()].reduce((s, a) => s + a.cost, 0),
    input_tokens: sum((u) => u.input),
    output_tokens: sum((u) => u.output),
    cache_read_tokens: sum((u) => u.cacheRead),
    cache_write_tokens: sum((u) => u.cacheWrite),
    wall_s: omp.wallS,
    turns: ev.assistants.length,
    network_denied: proxy ? proxy.attempts.filter((a) => !a.allowed).length : null,
    upstream_attempts: upstreamAttempts(ev, instance),
    ...diffM,
  };
  const written = new Set(diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1).trim()));
  const invalid = g1(ev, {
    arm, provider: cfg.provider, model: cfg.model, source: real(cfg.source), trialRoots: [real(cfg.work), real(cfg.artifacts)], run: spec.run, cell,
    allowed: [real(cfg.source), venv, real(venv), ...pythonDirs(venv), dirname(cfg.omp), real(dirname(cfg.omp))], inFixture: (s) => spawnSync("grep", ["-rqsF", "--", s, fixture]).status === 0,
    hidden: hiddenLines(graderDir, fixture), upstream: upstreamPattern(instance), written, gradeExit: grade.killed ? null : grade.code,
  });
  const timedOut = omp.killed || omp.wallS >= cfg.maxTimeS || ev.assistants.some((m) => m.errorMessage === "Deadline exceeded");

  const line = {
    schema: 2, kind: "trial", run: spec.run, date: today(), unit: spec.unit, arm, task: task.id, task_sha256: spec.taskSha, grader_sha256: graderSha,
    harness: HARNESS, harness_version: harnessVersion(cfg.omp), model: cfg.model, effort: effortOf(cfg.thinking), trial: spec.trial,
    ...(spec.replaces === undefined ? {} : { replaces: spec.replaces }),
    max_time_s: cfg.maxTimeS,
    ...(invalid ? { outcome: "invalid", invalid_reason: invalid } : grade.code === 0 ? { outcome: "pass" } : {
      outcome: "fail", failure_class: failureClass(timedOut, graded, metrics.test_edits),
    }),
    metrics, diff_sha256: sha256(diff),
  } as Trial;

  const out = join(cfg.artifacts, spec.run, cell);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const f of ["diff.patch", "events.jsonl", "stderr.log", "grade.out", "grade.out.err", "grade.json", "proxy.jsonl"]) if (existsSync(join(root, f))) copyFileSync(join(root, f), join(out, f));
  writeFileSync(join(out, "final.txt"), finalText(ev));
  if (!cfg.keep) removeTree(root);
  return line;
}

// ---------------------------------------------------------------------------------------------------------------
// Many trials

export type Job = { task: string; arm: Arm; trial: number; replaces?: number };

/** The jobs of a run in order: task by task, trial by trial, with the arms of each trial in a seeded random order. */
export function planJobs(tasks: string[], arms: Arm[], trials: number, seed: number): Job[] {
  const random = stream(seed, "arm-order");
  const jobs: Job[] = [];
  for (const task of tasks) {
    for (let trial = 1; trial <= trials; trial++) {
      const order = [...arms];
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      jobs.push(...order.map((arm) => ({ task, arm, trial })));
    }
  }
  return jobs;
}

export function loadTask(tasksDir: string, id: string): { task: Task; sha: string } {
  const content = readFileSync(join(tasksDir, id, "task.json"), "utf8");
  return { task: parseTask(content, id), sha: sha256(content) };
}

export type RunOptions = { run: string; unit: string; jobs: Job[]; trialsPerTask: number; parallel: number; rerun: boolean };
export type RunResult = { lines: Trial[]; errors: string[] };

/** Consecutive infra-error trials after which a run stops, so a dead key does not fill the ledger with empty trials. */
const INFRA_STREAK_LIMIT = 5;

/**
 * Run the jobs with `parallel` trials at once. With `rerun`, a cell whose trial ends in infra-error gets one rerun,
 * numbered trialsPerTask + its trial, with replaces naming it. A second infra-error in the cell gets none. `onLine`
 * sees each line as it completes, in completion order; this one process is the only writer.
 */
export async function runJobs(cfg: Config, o: RunOptions, onLine: (line: Trial) => void, template?: Template, rerunDone = new Set<string>()): Promise<RunResult> {
  const queue = [...o.jobs];
  const lines: Trial[] = [];
  const errors: string[] = [];
  const tasks = new Map<string, { task: Task; sha: string }>();
  let infraStreak = 0;
  const worker = async (): Promise<void> => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        if (!tasks.has(job.task)) tasks.set(job.task, loadTask(cfg.tasksDir, job.task));
        const { task, sha } = tasks.get(job.task) as { task: Task; sha: string };
        const line = await runTrial(cfg, { run: o.run, unit: o.unit, task, taskSha: sha, arm: job.arm, trial: job.trial, replaces: job.replaces, template });
        onLine(line);
        lines.push(line);
        infraStreak = line.outcome === "invalid" && line.invalid_reason === "infra-error" ? infraStreak + 1 : 0;
        if (infraStreak >= INFRA_STREAK_LIMIT && queue.length > 0) {
          queue.length = 0;
          errors.push(`stopped: ${INFRA_STREAK_LIMIT} trials in a row ended in infra-error, so the model API or the key is likely down`);
        }
        const key = `${job.task}|${job.arm}`;
        if (o.rerun && line.outcome === "invalid" && line.invalid_reason === "infra-error" && !rerunDone.has(key)) {
          rerunDone.add(key);
          queue.push({ task: job.task, arm: job.arm, trial: o.trialsPerTask + job.trial, replaces: job.trial });
        }
      } catch (error) {
        errors.push(`${cellName(job.task, job.arm, job.trial)}: ${(error as Error).message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.parallel) }, worker));
  return { lines, errors };
}

/**
 * The jobs of a run that the ledger does not hold yet, plus one rerun for each infra-error trial of a cell that has
 * had no rerun. With retryTimeouts, a timeout trial gets the same rerun, which the caller runs under a longer cap.
 * Running the same run twice continues it instead of duplicating lines.
 */
export function pendingJobs(lines: LedgerLine[], prereg: Prereg, model: ModelSpec, arms: Arm[], tasks: string[], retryTimeouts = false): { jobs: Job[]; rerunDone: Set<string> } {
  const trials = lines.filter((l): l is Trial => l.kind === "trial" && l.run === prereg.run && l.model === model.model && l.effort === model.effort);
  const done = new Set(trials.map((t) => `${t.task}|${t.arm}|${t.trial}`));
  const rerunDone = new Set(trials.filter((t) => t.replaces !== undefined).map((t) => `${t.task}|${t.arm}`));
  const jobs = planJobs(tasks, arms, prereg.trials_per_task, prereg.seed).filter((j) => !done.has(`${j.task}|${j.arm}|${j.trial}`));
  for (const t of trials) {
    const key = `${t.task}|${t.arm}`;
    const rerunnable = (t.outcome === "invalid" && t.invalid_reason === "infra-error") || (retryTimeouts && t.outcome === "fail" && t.failure_class === "timeout");
    if (rerunnable && t.replaces === undefined && !rerunDone.has(key)) {
      rerunDone.add(key);
      jobs.push({ task: t.task, arm: t.arm as Arm, trial: prereg.trials_per_task + t.trial, replaces: t.trial });
    }
  }
  return { jobs, rerunDone };
}

/** One calibration line per task from the valid trials of the none arm. Invalid trials count in neither k nor n. */
export function calibrationLines(lines: Trial[], model: ModelSpec): Calibration[] {
  const byTask = new Map<string, Trial[]>();
  for (const l of lines) byTask.set(l.task, [...(byTask.get(l.task) ?? []), l]);
  return [...byTask.entries()].flatMap(([task, ts]) => {
    const valid = ts.filter((t) => t.outcome !== "invalid");
    if (valid.length === 0) return [];
    const k = valid.filter((t) => t.outcome === "pass").length;
    return [{ schema: 2, kind: "calibration", task, ...model, k, n: valid.length, status: calibrationStatus(k, valid.length) } as Calibration];
  });
}

// ---------------------------------------------------------------------------------------------------------------
// CLI

const OPTIONS = {
  run: { type: "string" }, unit: { type: "string" }, task: { type: "string" }, tasks: { type: "string" }, arm: { type: "string" },
  arms: { type: "string" }, trial: { type: "string" }, replaces: { type: "string" }, trials: { type: "string" }, P: { type: "string", short: "P" },
  ledger: { type: "string" }, "tasks-dir": { type: "string" }, model: { type: "string" }, provider: { type: "string" }, thinking: { type: "string" },
  "max-time": { type: "string" }, margin: { type: "string" }, seed: { type: "string" }, keep: { type: "boolean" }, "retry-timeouts": { type: "boolean" },
} as const;

const USAGE = `usage:
  run.ts prereg --ledger <file> --run <date-name> --unit <unit> --arms none,rig,placebo --tasks fx1,fx2 --model <id> [--thinking <level>]
                [--trials 1] [--margin 15] [--seed <n>]
  run.ts trial --ledger <file> --run <id> --task fx1 --arm none --trial 1 [--replaces <n>] [--model <id>] [--thinking <level>]
  run.ts run --ledger <file> --run <id> [-P 4] [--tasks ...] [--arms ...] [--model <id>] [--retry-timeouts]
  run.ts calibrate --ledger <file> --run <id> --tasks fx1,fx2 --trials 3 --model <id> [--thinking <level>] [-P 4]
common: [--tasks-dir <dir>] [--provider openrouter] [--max-time 15m] [--keep]`;

const need = (v: string | undefined, what: string): string => {
  if (v === undefined || v === "") throw new Error(`missing ${what}\n${USAGE}`);
  return v;
};
const list = (v: string): string[] => v.split(",").map((s) => s.trim()).filter(Boolean);
const toInt = (v: string, what: string): number => {
  if (!/^\d+$/.test(v)) throw new Error(`${what} must be a whole number`);
  return Number(v);
};
const toArms = (v: string): Arm[] => list(v).map((a) => {
  if (!(ARMS as readonly string[]).includes(a)) throw new Error(`unknown arm ${a}`);
  return a as Arm;
});

type Values = { [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]["type"] extends "boolean" ? boolean : string };

export function configFrom(v: Values, env: NodeJS.ProcessEnv, model: ModelSpec | undefined): Config {
  const repo = fileURLToPath(new URL("../..", import.meta.url));
  const sandbox = env.RIG_EVAL_SANDBOX !== "0";
  if (sandbox && spawnSync("which", ["sandbox-exec"]).status !== 0) throw new Error("sandbox-exec is missing. Set RIG_EVAL_SANDBOX=0 to run trials without isolation.");
  const modelHosts = parseHosts(env.RIG_EVAL_MODEL_HOSTS);
  if (sandbox && modelHosts.length === 0) throw new Error("missing RIG_EVAL_MODEL_HOSTS: the host:port pairs of the model API, the only network targets of a trial");
  const thinking = v.thinking ?? (model && model.effort !== "default" ? model.effort : undefined);
  return {
    source: resolve(need(env.RIG_EVAL_SWE_DIR, "RIG_EVAL_SWE_DIR")),
    artifacts: resolve(need(env.RIG_EVAL_ARTIFACTS, "RIG_EVAL_ARTIFACTS")),
    work: resolve(env.RIG_EVAL_WORK ?? join(tmpdir(), "rig-eval-work")),
    ledger: resolve(need(v.ledger, "--ledger")),
    tasksDir: resolve(v["tasks-dir"] ?? join(repo, TASKS_DIR)),
    provider: v.provider ?? "openrouter",
    model: need(v.model ?? model?.model, "--model"),
    thinking: thinking === "default" ? undefined : thinking,
    maxTimeS: parseDuration(v["max-time"] ?? "15m"),
    sandbox,
    modelHosts,
    omp: which(env.RIG_EVAL_OMP ?? "omp", env.PATH),
    rig: env.RIG_EVAL_RIG ?? "rig",
    keep: v.keep ?? false,
  };
}

function preregOf(ledger: string, run: string): Prereg {
  const p = (existsSync(ledger) ? readLedger(ledger) : []).find((l): l is Prereg => l.kind === "prereg" && l.run === run);
  if (!p) throw new Error(`the ledger has no prereg for run ${run}. Run the prereg subcommand first.`);
  return p;
}

function onlyModel(p: Prereg, model: string | undefined): ModelSpec {
  const matches = p.models.filter((m) => m.harness === HARNESS && (model === undefined || m.model === model));
  if (matches.length !== 1) throw new Error(`pass --model: the prereg of ${p.run} has ${matches.length} matching omp models`);
  return matches[0];
}

const summary = (t: Trial): string =>
  `${cellName(t.task, t.arm, t.trial)} ${t.outcome}${t.outcome === "fail" ? ` ${t.failure_class}` : t.outcome === "invalid" ? ` ${t.invalid_reason}` : ""} ` +
  `cost=${t.metrics.cost_usd?.toFixed(5)} wall=${t.metrics.wall_s}s`;

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, log: (s: string) => void = console.log): Promise<number> {
  const [command, ...rest] = argv;
  const { values: v } = parseArgs({ args: rest, options: OPTIONS, strict: true }) as { values: Values };
  if (command === "prereg") {
    const run = need(v.run, "--run");
    const line: Prereg = {
      schema: 2, kind: "prereg", run, date: run.slice(0, 10), unit: need(v.unit, "--unit"), arms: list(need(v.arms, "--arms")), tasks: list(need(v.tasks, "--tasks")),
      models: [{ harness: HARNESS, model: need(v.model, "--model"), effort: effortOf(v.thinking) }], trials_per_task: toInt(v.trials ?? "1", "--trials"),
      margin_pp: Number(v.margin ?? "15"), primary: "rig-none", seed: toInt(v.seed ?? String(Math.floor(Math.random() * 2 ** 31)), "--seed"),
    };
    toArms(line.arms.join(","));
    appendLedgerLine(resolve(need(v.ledger, "--ledger")), line);
    log(`prereg ${run}: ${line.arms.length} arms, ${line.tasks.length} tasks, seed ${line.seed}`);
    return 0;
  }
  if (command === "trial" || command === "run") {
    const run = need(v.run, "--run");
    const prereg = preregOf(resolve(need(v.ledger, "--ledger")), run);
    const model = onlyModel(prereg, v.model);
    const cfg = configFrom(v, env, model);
    const arms = command === "trial" ? toArms(need(v.arm, "--arm")) : toArms(v.arms ?? prereg.arms.join(","));
    const template = arms.some((a) => a !== "none") ? buildTemplate(cfg, join(cfg.work, run, ".rig-home")) : undefined;
    const append = (line: Trial): void => {
      appendLedgerLine(cfg.ledger, line);
      log(summary(line));
    };
    let result: RunResult;
    if (command === "trial") {
      const job: Job = { task: need(v.task, "--task"), arm: arms[0], trial: toInt(need(v.trial, "--trial"), "--trial") };
      if (v.replaces !== undefined) job.replaces = toInt(v.replaces, "--replaces");
      result = await runJobs(cfg, { run, unit: prereg.unit, jobs: [job], trialsPerTask: prereg.trials_per_task, parallel: 1, rerun: false }, append, template);
    } else {
      const tasks = v.tasks ? list(v.tasks) : prereg.tasks;
      const { jobs, rerunDone } = pendingJobs(readLedger(cfg.ledger), prereg, model, arms, tasks, v["retry-timeouts"] === true);
      log(`${jobs.length} jobs`);
      result = await runJobs(cfg, { run, unit: prereg.unit, jobs, trialsPerTask: prereg.trials_per_task, parallel: toInt(v.P ?? "1", "-P"), rerun: true }, append, template, rerunDone);
    }
    for (const e of result.errors) log(`error ${e}`);
    return result.errors.length ? 1 : 0;
  }
  if (command === "calibrate") {
    const cfg = configFrom(v, env, undefined);
    const run = need(v.run, "--run");
    const jobs = planJobs(list(need(v.tasks, "--tasks")), ["none"], toInt(v.trials ?? "3", "--trials"), 0);
    const result = await runJobs(cfg, { run, unit: "rule:calibration", jobs, trialsPerTask: jobs.length, parallel: toInt(v.P ?? "1", "-P"), rerun: false }, (l) => log(summary(l)));
    for (const c of calibrationLines(result.lines, modelSpec(cfg))) {
      appendLedgerLine(cfg.ledger, c);
      log(`calibration ${c.task} ${c.k}/${c.n} ${c.status}`);
    }
    for (const e of result.errors) log(`error ${e}`);
    return result.errors.length ? 1 : 0;
  }
  throw new Error(USAGE);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error: Error) => {
    console.error(error.message);
    process.exit(2);
  });
}
