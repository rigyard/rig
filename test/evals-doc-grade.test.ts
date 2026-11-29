// The documentation grade passes on the fact patterns and the word limit alone. vale only adds slop_hits.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { docMetrics, gradeDoc, sentences, valeHits } from "../scripts/evals/doc-grade.ts";
import type { DocSpec } from "../scripts/evals/ledger.ts";

const spec: DocSpec = {
  facts: [
    { id: "offset", pattern: "\\(page - 1\\) \\* size", wrong: ["page \\* size\\b(?! -)"] },
    { id: "caller", pattern: "listOrders", wrong: ["listOrders (?:still|now) subtracts"] },
  ],
  max_words: 40,
};
const NO_VALE = { vale: "rig-test-no-such-vale-binary" };
const hasVale = spawnSync("vale", ["--version"]).status === 0;

describe("gradeDoc", () => {
  const good = "# Fix pagination\n\nThe offset is now (page - 1) * size. The fix removes the extra subtraction from listOrders.\n";

  test("passes a document that states every fact within the word limit", () => {
    const g = gradeDoc(good, spec, NO_VALE);
    assert.deepEqual([g.facts_found, g.facts_total, g.wrong_facts, g.missing, g.wrong, g.pass], [2, 2, 0, [], [], true]);
    assert.equal(g.words, 17);
    assert.equal(g.words_per_fact, 8.5);
  });

  test("matches fact patterns case-insensitively", () => assert.equal(gradeDoc(good.replace("listOrders", "LISTORDERS"), spec, NO_VALE).pass, true));

  test("fails a document that misses a fact", () => {
    const g = gradeDoc("The offset is now (page - 1) * size.", spec, NO_VALE);
    assert.deepEqual([g.facts_found, g.missing, g.pass], [1, ["caller"], false]);
  });

  test("fails a document that states a wrong fact, even when every fact is found", () => {
    const g = gradeDoc(`${good} listOrders still subtracts one.`, spec, NO_VALE);
    assert.deepEqual([g.facts_found, g.wrong_facts, g.wrong, g.pass], [2, 1, ["caller"], false]);
  });

  test("fails a document over max_words, and has no limit without max_words", () => {
    const long = `${good}\n${"More words here. ".repeat(10)}`;
    assert.equal(gradeDoc(long, spec, NO_VALE).pass, false);
    assert.equal(gradeDoc(long, { facts: spec.facts }, NO_VALE).pass, true);
  });

  test("has no words per fact when no fact is found, and no sentence length for an empty document", () => {
    const g = gradeDoc("", spec, NO_VALE);
    assert.deepEqual([g.words, g.words_per_fact, g.mean_sentence_words, g.long_sentences], [0, null, null, 0]);
  });

  test("counts sentences over 25 words and leaves fenced code out", () => {
    const long = `${Array.from({ length: 26 }, (_, i) => `w${i}`).join(" ")}.`;
    const doc = `Short one. ${long}\n\n\`\`\`\n${long}\n\`\`\`\n\n- A list item\n- Another item`;
    assert.deepEqual(sentences(doc), ["Short one.", long, "- A list item", "- Another item"]);
    const g = gradeDoc(doc, spec, NO_VALE);
    assert.equal(g.long_sentences, 1);
    assert.equal(g.mean_sentence_words, 33 / 4);
  });

  test("a missing vale binary gives slop_hits null and says so, and the pass verdict does not change", () => {
    const g = gradeDoc(good, spec, NO_VALE);
    assert.deepEqual([g.slop_hits, g.vale_status, g.pass], [null, "missing", true]);
  });

  test("a vale run that fails gives slop_hits null with status error", () =>
    assert.deepEqual(valeHits(good, { valeConfig: "rig-test-no-such-config.ini", vale: hasVale ? "vale" : NO_VALE.vale }).hits, null));

  test("counts only Unslop alerts, so a style from a user config adds nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "fake-vale-"));
    const bin = join(dir, "vale");
    const alerts = [{ Check: "Unslop.Hype" }, { Check: "Vale.Spelling" }, { Check: "Unslop.EmDash" }];
    writeFileSync(bin, `#!/bin/sh\ncat >/dev/null\necho '${JSON.stringify({ "stdin.md": alerts })}'\n`);
    chmodSync(bin, 0o755);
    assert.deepEqual(valeHits(good, { vale: bin }), { hits: 2, status: "ok" });
  });

  test("docMetrics keeps exactly the ledger doc metrics", () =>
    assert.deepEqual(Object.keys(docMetrics(gradeDoc(good, spec, NO_VALE))).sort(), [
      "facts_found", "facts_total", "long_sentences", "mean_sentence_words", "slop_hits", "words", "words_per_fact", "wrong_facts",
    ]));
});

describe("the Unslop vale style", { skip: hasVale ? false : "vale is not installed" }, () => {
  const cases: [string, string][] = [
    ["Hype", "This seamless change is robust."],
    ["Hedges", "The parser might fail."],
    ["Filler", "It is worth noting that the parser fails."],
    ["EmDash", "The parser fails — rarely."],
    ["NotXButY", "The change is not just a patch, but a rewrite."],
    ["RuleOfThree", "The code is simple, elegant, and effective."],
  ];
  for (const [rule, text] of cases) test(`${rule} flags "${text}"`, () => assert.ok((valeHits(text).hits ?? 0) >= 1));
  test("a plain sentence has no hits", () => assert.deepEqual(valeHits("The offset is now (page - 1) * size.\n"), { hits: 0, status: "ok" }));
  test("pass does not depend on slop_hits", () => {
    const sloppy = "The seamless fix sets (page - 1) * size — and listOrders drops its subtraction.";
    const withVale = gradeDoc(sloppy, spec);
    assert.ok((withVale.slop_hits ?? 0) >= 2);
    assert.equal(withVale.pass, gradeDoc(sloppy, spec, NO_VALE).pass);
    assert.equal(withVale.pass, true);
  });
});
