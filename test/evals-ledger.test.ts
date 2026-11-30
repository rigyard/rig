// The evals ledger and task.json parsers reject every malformed line, and the committed ledger only grows.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { appendLedgerLine, LEDGER_FILE, ledgerGitProblem, parseLedger, parseTask, type Prereg, type Trial } from "../scripts/evals/ledger.ts";
import { audit, calibration, GRADER_SHA, graderCheck, jsonl, metrics, prereg, trial } from "./evals-ledger.helpers.ts";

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

  test("accepts a trial with or without upstream_attempts", () => {
    const lines = parseLedger(jsonl([prereg(), trial("rig", "fx1", 1, "pass"), trial("none", "fx1", 1, "pass", { metrics: metrics({ upstream_attempts: 2 }) })]));
    assert.deepEqual(lines.map((l) => (l.kind === "trial" ? l.metrics.upstream_attempts : "-")), ["-", undefined, 2]);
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
    ["a negative upstream_attempts", [prereg(), trial("rig", "fx1", 1, "pass", { metrics: metrics({ upstream_attempts: -1 }) })], /bad value for metrics/],
    ["a negative token count", [prereg(), trial("rig", "fx1", 1, "pass", { metrics: { ...trial("rig", "fx1", 1, "pass").metrics, input_tokens: -1 } })], /bad value for metrics/],
    ["a trial before its prereg", [trial("rig", "fx1", 1, "pass")], /no earlier prereg/],
    ["a trial of an arm outside the prereg", [prereg(), trial("placebo", "fx1", 1, "pass")], /arm placebo is not in the prereg/],
    ["a trial of a task outside the prereg", [prereg(), trial("rig", "fx2", 1, "pass")], /task fx2 is not in the prereg/],
    ["a trial above trials_per_task", [prereg(), trial("rig", "fx1", 4, "pass")], /above trials_per_task 3 and replaces no trial/],
    ["a rerun of no earlier trial", [prereg(), trial("rig", "fx1", 4, "pass", { replaces: 1 })], /replaces 1, which is no earlier trial/],
    ["a rerun of a trial of another arm", [prereg(), trial("none", "fx1", 1, "invalid"), trial("rig", "fx1", 4, "pass", { replaces: 1 })], /no earlier trial/],
    ["a rerun of a pass", [prereg(), trial("rig", "fx1", 1, "pass"), trial("rig", "fx1", 4, "pass", { replaces: 1 })], /neither an infra-error trial nor a timeout/],
    [
      "a rerun of a grader-read trial",
      [prereg(), trial("rig", "fx1", 1, "invalid", { invalid_reason: "grader-read" }), trial("rig", "fx1", 4, "pass", { replaces: 1 })],
      /neither an infra-error trial nor a timeout/,
    ],
    [
      "a second rerun of one trial",
      [prereg(), trial("rig", "fx1", 1, "invalid"), trial("rig", "fx1", 4, "invalid", { replaces: 1 }), trial("rig", "fx1", 5, "pass", { replaces: 1 })],
      /trial 1 is already replaced/,
    ],
    ["a rerun of a non-timeout failure", [prereg(), trial("rig", "fx1", 1, "fail"), trial("rig", "fx1", 4, "pass", { replaces: 1, max_time_s: 900 })], /neither an infra-error trial nor a timeout/],
    ["a rerun of a timeout under the same cap", [prereg(), trial("rig", "fx1", 1, "fail", { failure_class: "timeout" }), trial("rig", "fx1", 4, "pass", { replaces: 1 })], /max_time_s must exceed 600/],
    ["a rerun of a timeout under a shorter cap", [prereg(), trial("rig", "fx1", 1, "fail", { failure_class: "timeout", max_time_s: 900 }), trial("rig", "fx1", 4, "pass", { replaces: 1, max_time_s: 600 })], /max_time_s must exceed 900/],
    ["a rerun above 2 x trials_per_task", [prereg(), trial("rig", "fx1", 1, "invalid"), trial("rig", "fx1", 7, "pass", { replaces: 1 })], /above 2 x trials_per_task/],
    ["an IP address outside harness_version", [prereg(), trial("rig", "fx1", 1, "pass", { harness: ["10", "0", "0", "1"].join(".") })], /IP address/],
    ["a private host in harness_version", [prereg(), trial("rig", "fx1", 1, "pass", { harness_version: "localhost" })], /localhost/],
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

  test("accepts a chain of reruns of infra-error trials up to 2 x trials_per_task", () => {
    const lines = [prereg(), trial("rig", "fx1", 1, "invalid"), trial("rig", "fx1", 4, "invalid", { replaces: 1 }), trial("rig", "fx1", 6, "pass", { replaces: 4 })];
    assert.equal(parseLedger(jsonl(lines)).length, 4);
  });

  test("accepts a rerun of a timeout under a longer cap", () => {
    const lines = [prereg(), trial("rig", "fx1", 1, "fail", { failure_class: "timeout" }), trial("rig", "fx1", 4, "pass", { replaces: 1, max_time_s: 900 })];
    assert.equal(parseLedger(jsonl(lines)).length, 3);
  });

  test("finds a private path behind a JSON escape or in the first value of a duplicate key", () => {
    const path = ["/Us", "ers/someone/x"].join("");
    const escaped = `{"unit":"${path.replace("/", "\\u002f")}","kind":"x"}\n`;
    assert.ok(!escaped.includes(path));
    assert.throws(() => parseLedger(escaped), /absolute local path/);
    assert.throws(() => parseLedger(`{"unit":"${path}","unit":"rule:x","kind":"x"}\n`), /absolute local path/);
    assert.throws(() => parseLedger(`{"harness_version":"${path}","harness_version":"1","kind":"x"}\n`), /absolute local path/);
  });

  test("accepts a four-part harness_version, which looks like an IP address", () => {
    assert.doesNotThrow(() => parseLedger(jsonl([prereg(), trial("rig", "fx1", 1, "pass", { harness_version: "1.2.3.4" })])));
  });

  test("calibration status follows the 20 to 80 % band, both ends inclusive", () => {
    assert.doesNotThrow(() => parseLedger(jsonl([calibration("fx1", 2, 10, "ok"), calibration("fx2", 8, 10, "ok")])));
    rejects([calibration("fx1", 1, 10, "ok")], /status must be floor/);
  });

  test("calibration status is screen below 3 trials and follows the band from 3 trials on", () => {
    assert.doesNotThrow(() => parseLedger(jsonl([calibration("fx1", 2, 2, "screen"), calibration("fx2", 0, 1, "screen"), calibration("fx3", 1, 3, "ok")])));
    rejects([calibration("fx1", 2, 2, "ceiling")], /status must be screen/);
    rejects([calibration("fx1", 1, 2, "ok")], /status must be screen/);
    rejects([calibration("fx1", 3, 3, "screen")], /status must be ceiling/);
    rejects([calibration("fx1", 0, 3, "screen")], /status must be floor/);
  });
});

describe("appendLedgerLine", () => {
  test("creates the file, appends valid lines, and refuses an invalid line without writing", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ledger-")), "ledger.jsonl");
    appendLedgerLine(path, prereg());
    appendLedgerLine(path, trial("rig", "fx1", 1, "pass"));
    const before = readFileSync(path, "utf8");
    assert.equal(before, jsonl([prereg(), trial("rig", "fx1", 1, "pass")]));
    assert.throws(() => appendLedgerLine(path, trial("rig", "fx1", 1, "fail")), /ledger line 3: duplicate of an earlier trial/);
    assert.throws(() => appendLedgerLine(path, trial("rig", "fx1", 2, "pass", { harness: ["10", "0", "0", "1"].join(".") })), /IP address/);
    assert.equal(readFileSync(path, "utf8"), before);
  });

  test("refuses a first line that breaks a link and leaves no file", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ledger-")), "ledger.jsonl");
    assert.throws(() => appendLedgerLine(path, trial("rig", "fx1", 1, "pass")), /no earlier prereg/);
    assert.equal(existsSync(path), false);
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

  const doc = { ...task, type: "documentation", doc: { facts: [{ id: "off-by-one", pattern: "page \\(?- ?1", wrong: ["0-based"], claim: "the fix subtracts one" }], max_words: 200 } };
  test("accepts a documentation task with a doc block", () => assert.deepEqual(parseTask(JSON.stringify(doc)), doc));
  const badDoc: [string, unknown, RegExp][] = [
    ["a documentation task without a doc block", { ...task, type: "documentation" }, /doc comes only, and always, with type documentation/],
    ["a doc block on a bug-fix task", { ...doc, type: "bug-fix" }, /doc comes only, and always, with type documentation/],
    ["a fact pattern that does not compile", { ...doc, doc: { facts: [{ id: "a", pattern: "(" }] } }, /bad value for doc/],
    ["a wrong pattern that does not compile", { ...doc, doc: { facts: [{ id: "a", pattern: "x", wrong: ["["] }] } }, /bad value for doc/],
    ["two facts with one id", { ...doc, doc: { facts: [{ id: "a", pattern: "x" }, { id: "a", pattern: "y" }] } }, /bad value for doc/],
    ["no facts", { ...doc, doc: { facts: [] } }, /bad value for doc/],
    ["a max_words of 0", { ...doc, doc: { ...doc.doc, max_words: 0 } }, /bad value for doc/],
    ["an unknown fact field", { ...doc, doc: { facts: [{ id: "a", pattern: "x", url: "y" }] } }, /bad value for doc/],
  ];
  for (const [name, value, pattern] of badDoc) test(`rejects ${name}`, () => assert.throws(() => parseTask(JSON.stringify(value)), pattern));
});

describe("documentation trials", () => {
  const docMetrics = { facts_found: 2, facts_total: 3, wrong_facts: 0, words: 120, words_per_fact: 60, mean_sentence_words: 12, long_sentences: 0, slop_hits: null };
  const scores = { model: "typesafe/jev-1.14-20261014", rules: { filler: 0.2, hype: null }, facts: { a: 0.9 }, pairwise: 0.6 };
  const lines = (over: Record<string, unknown>) => jsonl([prereg(), { ...trial("rig", "fx1", 1, "pass"), ...over }]);

  test("accept doc metrics and judges", () => {
    const parsed = parseLedger(lines({ metrics: metrics(docMetrics), judges: { jev: scores, basal: { ...scores, model: null } } }));
    assert.deepEqual((parsed[1] as Trial).judges?.jev, scores);
  });
  const bad: [string, Record<string, unknown>, RegExp][] = [
    ["some but not all doc metrics", { metrics: metrics({ words: 10 }) }, /bad value for metrics/],
    ["more facts found than facts", { metrics: metrics({ ...docMetrics, facts_found: 4 }) }, /bad value for metrics/],
    ["a probability above 1", { judges: { jev: { ...scores, pairwise: 1.5 } } }, /bad value for judges/],
    ["an unknown backend", { judges: { other: scores } }, /bad value for judges/],
    ["a judge model name that is not a model id", { judges: { basal: { ...scores, model: "a model" } } }, /bad value for judges/],
    ["a judge without facts", { judges: { basal: { model: null, rules: {}, pairwise: null } } }, /bad value for judges/],
  ];
  for (const [name, over, pattern] of bad) test(`reject ${name}`, () => assert.throws(() => parseLedger(lines(over)), pattern));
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
