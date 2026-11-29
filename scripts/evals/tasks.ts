// scripts/evals/tasks.ts — build evals/tasks/fx<N>/task.json from an imported SWE-rebench task source.
//
// The source directory comes from RIG_EVAL_SWE_DIR or --source. Its layout: fixtures/<id>/, graders/<id>/,
// prompts/<id>.md, venvs/<id>/, _private/<id>/{gold.patch,validation.json}, README.md. The registry stores no prompt,
// fixture or grader text, because those are third-party content. It stores only where they are and their hashes.
//
// - An instance is validated when _private/<id>/validation.json has verdict OK and fixtures/<id>/, graders/<id>/grade.sh,
//   prompts/<id>.md and _private/<id>/gold.patch exist.
// - Ids are stable: an instance that has a task.json keeps its fx number. New instances get the next numbers in
//   instance-id order.
// - grader_sha256 is graderHash() below.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseTask, type Task, validateTask } from "./ledger.ts";
import { parseDiff } from "./metrics.ts";

export const TASKS_DIR = "evals/tasks";
/** The grader files that decide a verdict, plus every file under tests/. env.sh is out: it holds a machine path. */
export const GRADER_FILES = ["grade.sh", "rig_grade_plugin.py", "f2p.txt", "p2p.txt", "deleted.txt"] as const;

const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

function filesUnder(dir: string, prefix = ""): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    return e.isDirectory() ? filesUnder(join(dir, e.name), rel) : e.isFile() ? [rel] : [];
  });
}

/**
 * The grader hash of one instance: sha256 of a manifest with one line `<sha256 of the file>  <path>` per file, sorted
 * by path, over GRADER_FILES that exist plus every file under tests/ (path tests/...). A missing file has no line.
 */
export function graderHash(graderDir: string): string {
  const paths = [...GRADER_FILES.filter((f) => existsSync(join(graderDir, f))), ...filesUnder(join(graderDir, "tests"), "tests")].sort();
  return sha256(paths.map((p) => `${sha256(readFileSync(join(graderDir, p)))}  ${p}\n`).join(""));
}

/** The files a gold patch touches, from its diff headers: the new path, or the old path of a deleted file. */
export function goldFiles(patch: string): string[] {
  return [...new Set(parseDiff(patch).map((f) => (f.newPath ?? f.oldPath) as string))];
}

/** The license column of the validation table in the import README, keyed by instance id. */
export function readmeLicenses(readme: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of readme.split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length > 4 && cells[0] === "" && /__/.test(cells[1]) && cells[3] !== "") out.set(cells[1], cells[3]);
  }
  return out;
}

function validated(source: string, id: string): boolean {
  const validation = join(source, "_private", id, "validation.json");
  if (!existsSync(validation)) return false;
  let verdict: unknown;
  try {
    verdict = (JSON.parse(readFileSync(validation, "utf8")) as { verdict?: unknown }).verdict;
  } catch {
    return false;
  }
  return verdict === "OK" && [
    join(source, "fixtures", id), join(source, "graders", id, "grade.sh"), join(source, "prompts", `${id}.md`), join(source, "_private", id, "gold.patch"),
  ].every((p) => existsSync(p));
}

/** The task.json of one instance with the given id. Throws when the result fails the task schema. */
export function taskFor(source: string, instance: string, id: string, licenses: Map<string, string>): Task {
  const task: Task = {
    id,
    type: instance.endsWith("_interface") ? "implementation" : "bug-fix",
    source: { benchmark: "SWE-rebench", instance, license: licenses.get(instance) ?? "see repo" },
    prompt_file: `prompts/${instance}.md`,
    grader_sha256: graderHash(join(source, "graders", instance)),
    gold_files: goldFiles(readFileSync(join(source, "_private", instance, "gold.patch"), "utf8")),
  };
  const errors = validateTask(task, id);
  if (errors.length) throw new Error(`${instance}: ${errors.join("; ")}`);
  return task;
}

/** The existing registry: instance id -> task, read from <tasksDir>/fx<N>/task.json. */
export function readRegistry(tasksDir: string): Map<string, Task> {
  const out = new Map<string, Task>();
  if (!existsSync(tasksDir)) return out;
  for (const dir of readdirSync(tasksDir)) {
    const file = join(tasksDir, dir, "task.json");
    if (!/^fx[1-9]\d*$/.test(dir) || !existsSync(file)) continue;
    const task = parseTask(readFileSync(file, "utf8"), dir);
    out.set(task.source.instance, task);
  }
  return out;
}

export type BuildResult = { added: string[]; updated: string[]; skipped: { instance: string; error: string }[]; stale: string[] };

/**
 * Write <tasksDir>/fx<N>/task.json for every validated instance of `source`. Existing ids keep their instance; new
 * instances get the next free numbers in sorted instance-id order. A registered instance that is no longer validated
 * keeps its file and is listed in `stale`. An instance whose task fails the schema is listed in `skipped`.
 */
export function buildRegistry(source: string, tasksDir: string): BuildResult {
  const existing = readRegistry(tasksDir);
  const licenses = existsSync(join(source, "README.md")) ? readmeLicenses(readFileSync(join(source, "README.md"), "utf8")) : new Map<string, string>();
  const instances = readdirSync(join(source, "fixtures")).filter((id) => statSync(join(source, "fixtures", id)).isDirectory() && validated(source, id)).sort();
  let next = Math.max(0, ...[...existing.values()].map((t) => Number(t.id.slice(2)))) + 1;
  const result: BuildResult = { added: [], updated: [], skipped: [], stale: [...existing.keys()].filter((i) => !instances.includes(i)).sort() };
  for (const instance of instances) {
    const known = existing.get(instance);
    const id = known?.id ?? `fx${next}`;
    let task: Task;
    try {
      task = taskFor(source, instance, id, licenses);
    } catch (error) {
      result.skipped.push({ instance, error: (error as Error).message });
      continue;
    }
    if (!known) next++;
    mkdirSync(join(tasksDir, id), { recursive: true });
    writeFileSync(join(tasksDir, id, "task.json"), `${JSON.stringify(task, null, 2)}\n`);
    (known ? result.updated : result.added).push(`${id} ${instance}`);
  }
  return result;
}

export function main(argv: string[]): void {
  const [command, ...rest] = argv;
  const value = (flag: string): string | undefined => {
    const at = rest.indexOf(flag);
    return at >= 0 ? rest[at + 1] : undefined;
  };
  if (command !== "build-registry") throw new Error("usage: tasks.ts build-registry [--source <dir>] [--tasks <dir>]");
  const source = value("--source") ?? process.env.RIG_EVAL_SWE_DIR;
  if (!source) throw new Error("set RIG_EVAL_SWE_DIR or pass --source");
  const tasksDir = resolve(value("--tasks") ?? join(fileURLToPath(new URL("../..", import.meta.url)), TASKS_DIR));
  const r = buildRegistry(resolve(source), tasksDir);
  for (const line of r.added) console.log(`added ${line}`);
  for (const s of r.skipped) console.log(`skipped ${s.instance}: ${s.error}`);
  for (const s of r.stale) console.log(`stale ${s} (no longer validated, file kept)`);
  console.log(`${r.added.length} added, ${r.updated.length} updated, ${r.skipped.length} skipped, ${r.stale.length} stale`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main(process.argv.slice(2));
