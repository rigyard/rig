// scripts/evals/metrics.ts — the change-size and slop metrics of one trial, from its final unified diff against the
// base (docs/design/evals.md, appendix D). Each metric is a count from text patterns, not a parse of the code:
//
// - comment_density: added comment lines / added non-blank lines, over Python (#) and JS/TS (//, /* */) files only.
//   Docstrings do not count. null when no such line was added.
// - debug_lines: added print(, console.log( or debugger lines outside test files, comment lines excluded.
// - test_edits: existing test files the diff changes or deletes, and 0 when the task type is test-writing. A test file
//   sits under a test/ or tests/ folder or is named test_*.py, *_test.py, *.test.* or *.spec.*.
// - out_of_scope_files: touched files that are not in gold_files, test files (new or existing) excluded.
// - one_caller_defs: new def, class or function names (not defined in the base of the same file, not dunder, not in
//   test files) that the post-change touched files name exactly once besides their definitions. Two calls on one
//   line count as two. Import statements of Python and JS/TS files are not uses.
//   Only the touched files are scanned, so a use in an unchanged file is missed, for example a call to a function
//   that the diff moved from one file to another. Dynamic references are missed too.
// - complexity_delta: scripts/evals/complexity.py over the touched Python files. null when python3 is missing, a file
//   does not parse, or no Python file is touched.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Task, TrialMetrics } from "./ledger.ts";

export type DiffMetricField =
  | "files_changed" | "lines_added" | "lines_removed" | "complexity_delta" | "comment_density" | "one_caller_defs" | "out_of_scope_files"
  | "test_edits" | "debug_lines";
export type DiffMetrics = Pick<TrialMetrics, DiffMetricField>;

type Hunk = { oldStart: number; oldCount: number; lines: string[] };
export type FileDiff = { oldPath: string | null; newPath: string | null; hunks: Hunk[] };

/** The longest the complexity script may run. spawnSync blocks the whole driver, so a hung script would stall every trial of a run. */
const COMPLEXITY_TIMEOUT_MS = 60_000;
const COMPLEXITY_SCRIPT = fileURLToPath(new URL("complexity.py", import.meta.url));
const stripPrefix = (p: string): string | null => (p === "/dev/null" ? null : p.replace(/^[ab]\//, ""));
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Split a git unified diff into files and hunks. Hunk bodies are read by the line counts of their headers. */
export function parseDiff(diff: string): FileDiff[] {
  const files: FileDiff[] = [];
  const lines = diff.split("\n");
  let file: FileDiff | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const git = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (git) {
      file = { oldPath: git[1], newPath: git[2], hunks: [] };
      files.push(file);
    } else if (file && line.startsWith("new file mode")) file.oldPath = null;
    else if (file && line.startsWith("deleted file mode")) file.newPath = null;
    else if (line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ")) {
      const oldPath = stripPrefix(line.slice(4).split("\t")[0]);
      const newPath = stripPrefix(lines[i + 1].slice(4).split("\t")[0]);
      if (!file || file.hunks.length) {
        file = { oldPath, newPath, hunks: [] };
        files.push(file);
      } else Object.assign(file, { oldPath, newPath });
      i++;
    } else {
      const header = line.match(HUNK);
      if (!header || !file) continue;
      let oldLeft = header[2] === undefined ? 1 : Number(header[2]);
      let newLeft = header[4] === undefined ? 1 : Number(header[4]);
      const hunk: Hunk = { oldStart: Number(header[1]), oldCount: oldLeft, lines: [] };
      while ((oldLeft > 0 || newLeft > 0) && i + 1 < lines.length) {
        const body = lines[++i];
        if (body.startsWith("\\")) continue;
        const tag = body[0] ?? " ";
        if (tag !== "+") oldLeft--;
        if (tag !== "-") newLeft--;
        hunk.lines.push(body === "" ? " " : body);
      }
      if (lines[i + 1]?.startsWith("\\")) i++;
      file.hunks.push(hunk);
    }
  }
  return files;
}

const pathOf = (f: FileDiff): string => (f.newPath ?? f.oldPath) as string;

export function isTestFile(path: string): boolean {
  const parts = path.split("/");
  const name = parts[parts.length - 1];
  return parts.slice(0, -1).some((p) => p === "test" || p === "tests") || /^test_.*\.py$/.test(name) || /_test\.py$/.test(name) || /\.(test|spec)\.[^.]+$/.test(name);
}

function language(path: string): "py" | "js" | null {
  if (path.endsWith(".py")) return "py";
  return /\.(js|jsx|ts|tsx|mjs|cjs)$/.test(path) ? "js" : null;
}

/** Which of the added lines of one file are comment lines. Block comments are tracked across the added lines only. */
function commentFlags(lang: "py" | "js", added: string[]): boolean[] {
  let inBlock = false;
  return added.map((raw) => {
    const line = raw.trim();
    if (lang === "py") return line.startsWith("#");
    if (inBlock) {
      if (line.includes("*/")) inBlock = false;
      return true;
    }
    if (line.startsWith("//")) return true;
    if (line.startsWith("/*")) {
      inBlock = !line.includes("*/");
      return true;
    }
    return false;
  });
}

const DEFS: Record<"py" | "js", RegExp[]> = {
  py: [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, /^\s*class\s+([A-Za-z_]\w*)/],
  js: [
    /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/,
    /\bclass\s+([A-Za-z_$][\w$]*)/,
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/,
  ],
};

/**
 * The lines of a file without its import statements: Python import and from-import lines with their parenthesized or
 * backslash continuations, JS/TS static import lines up to the line with the module string, and re-exports with from.
 */
function withoutImports(lang: "py" | "js", text: string): string[] {
  const out: string[] = [];
  let until: RegExp | null = null;
  for (const line of text.split("\n")) {
    if (until) {
      if (until.test(line)) until = null;
      continue;
    }
    if (lang === "py" && /^\s*(?:import\s|from\s+\S+\s+import\b)/.test(line)) {
      until = line.includes("(") && !line.includes(")") ? /\)/ : /\\$/.test(line) ? /^(?!.*\\$)/ : null;
    } else if (lang === "js" && (/^\s*import\b(?!\s*\()/.test(line) || /^\s*export\s*(?:\*|\{).*\bfrom\s*["']/.test(line))) {
      until = /\bfrom\s*["']|^\s*import\s*["']/.test(line) ? null : /\bfrom\s*["']|\}/;
    } else out.push(line);
  }
  return out;
}

function definedNames(lang: "py" | "js", lines: string[]): string[] {
  return lines.flatMap((line) => DEFS[lang].map((re) => line.match(re)?.[1]).filter((n): n is string => n !== undefined));
}

/** The new file text: the base with the hunks applied, plus the changed line numbers on each side. */
function apply(base: string, hunks: Hunk[]): { after: string; removed: number[]; added: number[] } {
  const old = base === "" ? [] : base.replace(/\n$/, "").split("\n");
  const out: string[] = [];
  const removed: number[] = [];
  const added: number[] = [];
  let at = 0;
  for (const hunk of hunks) {
    // A hunk with no old lines (diff -U0) inserts after line oldStart; any other hunk starts at line oldStart.
    const start = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    while (at < start) out.push(old[at++]);
    for (const line of hunk.lines) {
      if (line.startsWith("+")) {
        out.push(line.slice(1));
        added.push(out.length);
      } else if (line.startsWith("-")) removed.push(++at);
      else out.push(old[at++]);
    }
  }
  while (at < old.length) out.push(old[at++]);
  return { after: out.length ? `${out.join("\n")}\n` : "", removed, added };
}

const escape = (s: string): string => s.replace(/[$]/g, "\\$");

/**
 * The diff metrics of one trial of `task`. `base` returns the base content of a path the diff touches; it is called
 * only for files that exist before the change and must return the text. `python` is the interpreter for complexity.py.
 */
export function diffMetrics(diff: string, task: Pick<Task, "gold_files" | "type">, base: (path: string) => string, python = "python3", timeoutMs = COMPLEXITY_TIMEOUT_MS): DiffMetrics {
  const files = parseDiff(diff);
  let added = 0;
  let removed = 0;
  let codeAdded = 0;
  let comments = 0;
  let debug = 0;
  const after = new Map<string, string>();
  const newDefs: string[] = [];
  const pyFiles: { before: string | null; after: string | null; removed: number[]; added: number[] }[] = [];
  for (const file of files) {
    const path = pathOf(file);
    const lang = language(path);
    const test = isTestFile(path);
    const plus = file.hunks.flatMap((h) => h.lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1)));
    added += plus.length;
    removed += file.hunks.reduce((s, h) => s + h.lines.filter((l) => l.startsWith("-")).length, 0);
    const before = file.oldPath === null ? "" : base(file.oldPath);
    const applied = apply(before, file.hunks);
    if (file.newPath !== null) after.set(file.newPath, applied.after);
    if (lang === null) continue;
    const flags = commentFlags(lang, plus);
    codeAdded += plus.filter((l) => l.trim() !== "").length;
    comments += plus.filter((l, i) => flags[i] && l.trim() !== "").length;
    if (!test) debug += plus.filter((l, i) => !flags[i] && /\bprint\s*\(|\bconsole\.log\s*\(|\bdebugger\b/.test(l)).length;
    if (!test) {
      const existing = new Set(definedNames(lang, before.split("\n")));
      newDefs.push(...definedNames(lang, plus.filter((_, i) => !flags[i])).filter((n) => !existing.has(n) && !/^__.*__$/.test(n)));
    }
    if (lang === "py") {
      pyFiles.push({ before: file.oldPath === null ? null : before, after: file.newPath === null ? null : applied.after, removed: applied.removed, added: applied.added });
    }
  }
  const corpus = [...after.entries()].map(([p, text]) => {
    const lang = language(p);
    return lang ? withoutImports(lang, text).join("\n") : text;
  }).join("\n");
  const oneCaller = [...new Set(newDefs)].filter((name) => {
    const uses = corpus.match(new RegExp(`(?<![\\w$])${escape(name)}(?![\\w$])`, "g"))?.length ?? 0;
    const defs = [...after.entries()].reduce((s, [p, text]) => {
      const lang = language(p);
      return s + (lang ? definedNames(lang, text.split("\n")).filter((n) => n === name).length : 0);
    }, 0);
    return uses - defs === 1;
  }).length;
  return {
    files_changed: files.length,
    lines_added: added,
    lines_removed: removed,
    complexity_delta: pyFiles.length ? complexityDelta(pyFiles, python, timeoutMs) : null,
    comment_density: codeAdded ? comments / codeAdded : null,
    one_caller_defs: oneCaller,
    out_of_scope_files: files.filter((f) => !isTestFile(pathOf(f)) && !task.gold_files.includes(pathOf(f))).length,
    test_edits: task.type === "test-writing" ? 0 : files.filter((f) => f.oldPath !== null && isTestFile(f.oldPath)).length,
    debug_lines: debug,
  };
}

function complexityDelta(files: unknown[], python: string, timeoutMs: number): number | null {
  const run = spawnSync(python, ["-I", COMPLEXITY_SCRIPT], { input: JSON.stringify({ files }), encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL" });
  if (run.error || run.status !== 0) return null;
  const delta = (JSON.parse(run.stdout) as { delta: unknown }).delta;
  return typeof delta === "number" ? delta : null;
}
