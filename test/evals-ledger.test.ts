// The evals v2 ledger and task.json parsers reject every malformed line, and the committed ledger only grows.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { LEDGER_FILE, ledgerGitProblem, parseLedger, parseTask, type Prereg } from "../scripts/evals/ledger.ts";
import { audit, calibration, GRADER_SHA, graderCheck, jsonl, prereg, trial } from "./evals-ledger.helpers.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const valid = [prereg(), trial("rig", "fx1", 1, "fail"), trial("none", "fx1", 1, "pass"), calibration("fx1"), graderCheck("fx1"), audit("fx1", "rig", 1, "unknown")];
const rejects = (lines: unknown[], pattern: RegExp): void => assert.throws(() => parseLedger(jsonl(lines)), pattern);
const omit = (value: object, field: string): Record<string, unknown> => Object.fromEntries(Object.entries(value).filter(([k]) => k !== field));

describe("ledger parser", () => {
  test("accepts every kind of line and reads a missing margin as 15", () => {
    const lines = parseLedger(jsonl([omit(prereg(), "margin_pp"), ...valid.slice(1)]));
    assert.equal(lines.length, valid.length);
    assert.equal((lines[0] as Prereg).margin_pp, 15);
  });

  test("rejects invalid JSON", () => assert.throws(() => parseLedger("{\n"), /ledger line 1: not valid JSON/));

  test("names the line number of the first bad line", () => rejects([...valid, { kind: "trial" }], /^Error: ledger line 7: /));

  const cases: [string, unknown[], RegExp][] = [
    ["an unknown kind", [{ ...prereg(), kind: "cell" }], /kind must be/],
    ["a missing field", [omit(prereg(), "seed")], /missing field seed/],
    ["an unknown field", [{ ...prereg(), extra: 1 }], /unknown field extra/],
    ["schema 1", [{ ...prereg(), schema: 1 }], /bad value for schema/],
    ["a prereg without the none arm", [prereg({ arms: ["rig", "placebo"] })], /must include rig and none/],
    ["a run that does not start with its date", [prereg({ run: "2026-11-28-x" })], /start with the date/],
    ["a task id outside fxN", [prereg({ tasks: ["task1"] })], /bad value for tasks/],
    ["a duplicate prereg", [prereg(), prereg()], /already has a prereg/],
    ["a fail without failure_class", [prereg(), omit(trial("rig", "fx1", 1, "fail"), "failure_class")], /failure_class/],
    ["a pass with invalid_reason", [prereg(), trial("rig", "fx1", 1, "pass", { invalid_reason: "infra-error" })], /invalid_reason/],
    ["an unknown failure class", [prereg(), trial("rig", "fx1", 1, "fail", { failure_class: "flaky" })], /bad value for failure_class/],
    ["a missing metric", [prereg(), trial("rig", "fx1", 1, "pass", { metrics: omit(trial("rig", "fx1", 1, "pass").metrics, "turns") })], /bad value for metrics/],
    ["a negative token count", [prereg(), trial("rig", "fx1", 1, "pass", { metrics: { ...trial("rig", "fx1", 1, "pass").metrics, input_tokens: -1 } })], /bad value for metrics/],
    ["a trial before its prereg", [trial("rig", "fx1", 1, "pass")], /no earlier prereg/],
    ["a trial of an arm outside the prereg", [prereg(), trial("placebo", "fx1", 1, "pass")], /arm placebo is not in the prereg/],
    ["a trial of a task outside the prereg", [prereg(), trial("rig", "fx2", 1, "pass")], /task fx2 is not in the prereg/],
    ["a trial above trials_per_task", [prereg(), trial("rig", "fx1", 4, "pass")], /above trials_per_task/],
    ["a trial on an unregistered harness", [prereg(), trial("rig", "fx1", 1, "pass", { harness: "codex" })], /no prereg model runs on codex/],
    ["a trial of another unit", [prereg(), trial("rig", "fx1", 1, "pass", { unit: "rule:other" })], /differs from the prereg unit/],
    ["a duplicate trial", [prereg(), trial("rig", "fx1", 1, "pass"), trial("rig", "fx1", 1, "fail")], /duplicate of an earlier trial/],
    ["an audit of no trial", [prereg(), audit("fx1", "rig", 1, "correct")], /audit names no earlier trial/],
    ["a duplicate audit", [prereg(), trial("rig", "fx1", 1, "fail"), audit("fx1", "rig", 1, "correct"), audit("fx1", "rig", 1, "correct")], /duplicate of an earlier audit/],
    ["a calibration status that disagrees with k/n", [calibration("fx1", 9, 10, "ok")], /status must be ceiling/],
    ["a calibration with k above n", [calibration("fx1", 11, 10, "ceiling")], /k is larger than n/],
    ["a grader-check with more passes than patches", [{ ...graderCheck("fx1"), good_pass: 3 }], /good_pass is larger/],
    ["a grader-check without bad patches", [{ ...graderCheck("fx1"), bad_fail: 0, bad_total: 0 }], /bad value for bad_total/],
    ["an absolute local path", [{ ...prereg(), unit: `rule:x ${"/Us" + "ers/someone/x"}` }], /absolute local path/],
  ];
  for (const [name, lines, pattern] of cases) test(`rejects ${name}`, () => rejects(lines, pattern));

  test("calibration status follows the 20 to 80 % band, both ends inclusive", () => {
    assert.doesNotThrow(() => parseLedger(jsonl([calibration("fx1", 2, 10, "ok"), calibration("fx2", 8, 10, "ok")])));
    rejects([calibration("fx1", 1, 10, "ok")], /status must be floor/);
  });
});

describe("task.json parser", () => {
  const task = {
    id: "fx1", type: "bug-fix", source: { benchmark: "SWE-rebench", instance: "org__repo-1", license: "MIT" }, prompt_file: "prompt.md",
    grader_sha256: GRADER_SHA, gold_files: ["src/a.py"],
  };
  test("accepts a valid task in its own folder", () => assert.deepEqual(parseTask(JSON.stringify(task), "fx1"), task));
  const bad: [string, unknown, RegExp][] = [
    ["an unknown type", { ...task, type: "chore" }, /bad value for type/],
    ["empty gold_files", { ...task, gold_files: [] }, /bad value for gold_files/],
    ["an absolute prompt_file", { ...task, prompt_file: "/etc/prompt.md" }, /bad value for prompt_file/],
    ["a gold file that climbs out", { ...task, gold_files: ["../x.py"] }, /bad value for gold_files/],
    ["a source without a license", { ...task, source: { benchmark: "b", instance: "i" } }, /bad value for source/],
  ];
  for (const [name, value, pattern] of bad) test(`rejects ${name}`, () => assert.throws(() => parseTask(JSON.stringify(value)), pattern));
  test("rejects an id that differs from its folder", () => assert.throws(() => parseTask(JSON.stringify(task), "fx2"), /differs from its folder/));
  test("rejects invalid JSON", () => assert.throws(() => parseTask("{"), /not valid JSON/));
});

describe("committed ledger", () => {
  test("parses", () => assert.doesNotThrow(() => parseLedger(readFileSync(join(ROOT, LEDGER_FILE), "utf8"))));
  test("is append-only in git", () => assert.equal(ledgerGitProblem(ROOT), null));

  test("an edit of a committed line is caught", () => {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
    const git = (cwd: string, args: string[]): void => assert.equal(spawnSync("git", args, { cwd, env, encoding: "utf8" }).status, 0);
    const dir = mkdtempSync(join(tmpdir(), "ledger-"));
    mkdirSync(join(dir, "evals"));
    git(dir, ["init", "-q"]);
    writeFileSync(join(dir, LEDGER_FILE), "a\n");
    git(dir, ["add", "."]);
    git(dir, ["commit", "-qm", "one"]);
    writeFileSync(join(dir, LEDGER_FILE), "a\nb\n");
    assert.equal(ledgerGitProblem(dir), null);
    writeFileSync(join(dir, LEDGER_FILE), "x\nb\n");
    assert.match(ledgerGitProblem(dir) ?? "", /working tree edited or removed/);
  });
});
