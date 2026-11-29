// The optional judges call only endpoints from the environment, average the pairwise question over both orders, and
// turn every failure into a null cell. A loopback stub server stands in for both backends.

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, test } from "node:test";
import { BASAL_PATH, backends, JEV_PATH, judgeDoc, ledgerJudges, RULE_QUESTIONS } from "../scripts/evals/judge.ts";
import type { DocSpec } from "../scripts/evals/ledger.ts";

type Seen = { path: string; auth: string | undefined; body: { model?: string; state: string; questions: Record<string, { type: string; criteria?: object }> } };
type Reply = (seen: Seen) => { status?: number; body: unknown; delayMs?: number };

const KEY = "test-key-not-a-secret";
const spec: DocSpec = { facts: [{ id: "offset", pattern: "page - 1", claim: "the offset is (page - 1) * size" }, { id: "caller", pattern: "listOrders" }] };
const RIG = "rig document";
const NONE = "none document";

let server: Server;
let base = "";
let seen: Seen[] = [];
let reply: Reply;

/** Answers every noul with 0.3 and the pairwise question with P(A) = 0.8 when the rig document is A, 0.4 when it is B. */
const honest: Reply = ({ body }) => ({
  body: {
    model: "typesafe/jev-1.14-20261014",
    answers: Object.fromEntries(
      Object.entries(body.questions).map(([key, q]) =>
        q.type === "noul"
          ? [key, { type: "noul", noul: 0.3 }]
          : [key, { type: "choice", probabilities: body.state.startsWith(`Document A:\n\n${RIG}`) ? { A: 0.8, B: 0.2 } : { A: 0.4, B: 0.6 } }]),
    ),
  },
});

const read = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data));
  });

before(async () => {
  server = createServer(async (req, res) => {
    const s: Seen = { path: req.url ?? "", auth: req.headers.authorization, body: JSON.parse(await read(req)) };
    seen.push(s);
    const r = reply(s);
    setTimeout(() => {
      res.writeHead(r.status ?? 200, { "Content-Type": "application/json" });
      res.end(typeof r.body === "string" ? r.body : JSON.stringify(r.body));
    }, r.delayMs ?? 0);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { address, port } = server.address() as AddressInfo;
  base = `http://${address}:${port}/base`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  seen = [];
  reply = honest;
});

const jevEnv = (): Record<string, string> => ({ RIG_EVAL_JEV_MODEL: "typesafe/jev-1.14", RIG_EVAL_JEV_BASE_URL: `${base}/`, OPENROUTER_API_KEY: KEY });
const basalEnv = (): Record<string, string> => ({ RIG_EVAL_BASAL_URL: base });

describe("backends", () => {
  test("Jev needs its model, its base and the key; basal needs its URL", () => {
    const { RIG_EVAL_JEV_MODEL, RIG_EVAL_JEV_BASE_URL, OPENROUTER_API_KEY } = jevEnv();
    assert.deepEqual(backends({}), { jev: null, basal: null });
    assert.equal(backends({ RIG_EVAL_JEV_MODEL, RIG_EVAL_JEV_BASE_URL }).jev, null);
    assert.equal(backends({ RIG_EVAL_JEV_MODEL, OPENROUTER_API_KEY }).jev, null);
    assert.equal(backends({ RIG_EVAL_JEV_BASE_URL, OPENROUTER_API_KEY }).jev, null);
    assert.equal(backends({ ...jevEnv(), ...basalEnv() }).jev?.url, `${base}${JEV_PATH}`);
    assert.equal(backends(basalEnv()).basal?.url, `${base}${BASAL_PATH}`);
  });

  test("no backend is enabled: no call, both null, and no judges field", async () => {
    const j = await judgeDoc(RIG, spec, NONE, { env: {} });
    assert.deepEqual(j, { jev: null, basal: null });
    assert.equal(seen.length, 0);
    assert.equal(ledgerJudges(j), undefined);
  });
});

describe("judgeDoc", () => {
  test("Jev: bearer auth, the model in the body, a noul per rule and per claimed fact", async () => {
    const j = await judgeDoc(RIG, spec, null, { env: jevEnv() });
    assert.equal(j.basal, null);
    assert.deepEqual(j.jev, {
      model: "typesafe/jev-1.14-20261014",
      rules: Object.fromEntries(Object.keys(RULE_QUESTIONS).map((r) => [r, 0.3])),
      facts: { offset: 0.3 },
      pairwise: null,
    });
    assert.equal(seen.length, 1);
    assert.deepEqual([seen[0].path, seen[0].auth, seen[0].body.model, seen[0].body.state], [`/base${JEV_PATH}`, `Bearer ${KEY}`, "typesafe/jev-1.14", RIG]);
    assert.ok(Object.values(seen[0].body.questions).every((q) => q.type === "noul"));
  });

  test("basal: no auth and no model field", async () => {
    const j = await judgeDoc(RIG, spec, null, { env: basalEnv() });
    assert.equal(j.jev, null);
    assert.equal(j.basal?.facts.offset, 0.3);
    assert.deepEqual([seen[0].path, seen[0].auth, "model" in seen[0].body], [`/base${BASAL_PATH}`, undefined, false]);
  });

  test("pairwise asks the choice in both orders and averages them, for both backends", async () => {
    const j = await judgeDoc(RIG, spec, NONE, { env: { ...jevEnv(), ...basalEnv() } });
    assert.equal(j.jev?.pairwise, (0.8 + 0.6) / 2);
    assert.equal(j.basal?.pairwise, (0.8 + 0.6) / 2);
    const choices = seen.filter((s) => Object.values(s.body.questions).some((q) => q.type === "choice"));
    assert.equal(choices.length, 4);
    assert.deepEqual(choices[0].body.questions.pair.criteria && Object.keys(choices[0].body.questions.pair.criteria), ["A", "B"]);
    const firsts = choices.map((s) => s.body.state.startsWith(`Document A:\n\n${RIG}`)).sort();
    assert.deepEqual(firsts, [false, false, true, true]);
  });

  test("an HTTP error nulls every cell of that call, and the run goes on", async () => {
    reply = (s) => (Object.values(s.body.questions).some((q) => q.type === "choice") ? honest(s) : { status: 500, body: { error: "boom" } });
    const j = await judgeDoc(RIG, spec, NONE, { env: basalEnv() });
    assert.deepEqual([j.basal?.rules.filler, j.basal?.facts.offset, j.basal?.pairwise], [null, null, 0.7]);
    assert.equal(j.basal?.model, "typesafe/jev-1.14-20261014");
  });

  test("a refusal or a wrong answer type nulls only its cell", async () => {
    reply = (s) => {
      const r = honest(s) as { body: { answers: Record<string, unknown> } };
      if ("rule_hype" in r.body.answers) r.body.answers.rule_hype = { type: "refusal" };
      if ("rule_filler" in r.body.answers) r.body.answers.rule_filler = { type: "choice", probabilities: { A: 1 } };
      return r;
    };
    const j = await judgeDoc(RIG, spec, null, { env: basalEnv() });
    assert.deepEqual([j.basal?.rules.hype, j.basal?.rules.filler, j.basal?.rules.hedging], [null, null, 0.3]);
  });

  test("an answer without a type counts, as basal sends it", async () => {
    reply = (s) => ({ body: { answers: Object.fromEntries(Object.keys(s.body.questions).map((k) => [k, { noul: 0.4, probabilities: { A: 0.5, B: 0.5 } }])) } });
    const j = await judgeDoc(RIG, spec, NONE, { env: basalEnv() });
    assert.deepEqual([j.basal?.rules.hype, j.basal?.pairwise, j.basal?.model], [0.4, 0.5, null]);
  });

  test("one failed order makes pairwise null instead of a position-biased single order", async () => {
    reply = (s) => (s.body.state.startsWith(`Document A:\n\n${NONE}`) ? { status: 503, body: {} } : honest(s));
    assert.equal((await judgeDoc(RIG, spec, NONE, { env: basalEnv() })).basal?.pairwise, null);
  });

  test("a timeout, a body that is not JSON and a closed port give nulls, never a throw", async () => {
    reply = () => ({ body: {}, delayMs: 200 });
    const slow = await judgeDoc(RIG, spec, NONE, { env: basalEnv(), timeoutMs: 20 });
    assert.deepEqual([slow.basal?.model, slow.basal?.rules.hype, slow.basal?.pairwise], [null, null, null]);
    reply = () => ({ body: "not json" });
    assert.equal((await judgeDoc(RIG, spec, null, { env: basalEnv() })).basal?.facts.offset, null);
    const closed = await judgeDoc(RIG, spec, NONE, { env: basalEnv(), fetch: () => Promise.reject(new Error(`refused ${KEY}`)) });
    assert.deepEqual([closed.basal?.rules.hype, closed.basal?.pairwise], [null, null]);
  });

  test("the result keeps neither the key nor the endpoint, and a model name that is not a model id is dropped", async () => {
    reply = (s) => ({ body: { ...(honest(s).body as object), model: base } });
    const j = await judgeDoc(RIG, spec, NONE, { env: { ...jevEnv(), ...basalEnv() } });
    const text = JSON.stringify(j);
    assert.equal(j.jev?.model, null);
    assert.ok(!text.includes(KEY));
    assert.ok(!text.includes(base.split("/base")[0]));
  });

  test("ledgerJudges keeps only the enabled backends", async () => {
    const j = await judgeDoc(RIG, spec, null, { env: basalEnv() });
    assert.deepEqual(Object.keys(ledgerJudges(j) ?? {}), ["basal"]);
  });
});
