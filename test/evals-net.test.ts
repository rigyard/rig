// The network isolation of an evals trial: the allowlist proxy, the sandbox network rules, and the omp tool list.
// Every target is a stub on 127.0.0.1, so nothing here reaches the network.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer, connect, type Server } from "node:net";
import { join } from "node:path";
import { describe, test } from "node:test";
import { parseHosts, startProxy } from "../scripts/evals/proxy.ts";
import { buildRegistry } from "../scripts/evals/tasks.ts";
import { configFrom, OMP_TOOLS, ompArgs, proxyEnv, runTrial, sandboxProfile } from "../scripts/evals/run.ts";
import { MODEL, scenario, world } from "./evals-run.helpers.ts";

const NO_SANDBOX = spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status !== 0;

/** A TCP server on 127.0.0.1, or on `host`, that answers each connection with "pong" and closes it. */
function stub(host = "127.0.0.1"): Promise<{ server: Server; port: number }> {
  const server = createServer((s) => s.on("error", () => {}).end("pong"));
  return new Promise((done) => server.listen(0, host, () => done({ server, port: (server.address() as { port: number }).port })));
}

/** What a direct connection from this process, outside any sandbox, reads from host:port. */
function direct(port: number, host: string): Promise<string> {
  return new Promise((done) => {
    const s = connect(port, host);
    let got = "";
    s.on("data", (d) => (got += d));
    s.on("error", () => done(""));
    s.on("close", () => done(got));
  });
}

/** Send CONNECT target through the proxy. Resolve with the status, and the tunnel's reply when the status is 200. */
function tunnel(proxyPort: number, target: string): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const req = request({ host: "127.0.0.1", port: proxyPort, method: "CONNECT", path: target });
    req.on("connect", (res, socket) => {
      let body = "";
      socket.on("data", (d) => (body += d));
      socket.on("close", () => done({ status: res.statusCode ?? 0, body }));
      if (res.statusCode !== 200) socket.destroy();
    });
    req.on("error", fail);
    req.end();
  });
}

describe("proxy", () => {
  test("tunnels CONNECT to a listed host, answers 403 to any other target and to plain HTTP, and logs each attempt", async () => {
    const up = await stub();
    const other = await stub();
    const w = world([]);
    const log = join(w.root, "proxy.jsonl");
    const proxy = await startProxy([`127.0.0.1:${up.port}`], log);
    try {
      assert.deepEqual(await tunnel(proxy.port, `127.0.0.1:${up.port}`), { status: 200, body: "pong" });
      assert.equal((await tunnel(proxy.port, `127.0.0.1:${other.port}`)).status, 403);
      assert.equal((await tunnel(proxy.port, "api.example.invalid:443")).status, 403);
      const plain = await new Promise<number>((done) => request({ host: "127.0.0.1", port: proxy.port, path: `http://127.0.0.1:${up.port}/` }, (r) => done(r.statusCode ?? 0)).end());
      assert.equal(plain, 403);
    } finally {
      await proxy.close();
      up.server.close();
      other.server.close();
    }
    const logged = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(logged.map((l) => [l.method, l.allowed]), [["CONNECT", true], ["CONNECT", false], ["CONNECT", false], ["GET", false]]);
    assert.deepEqual(proxy.attempts.filter((a) => !a.allowed).map((a) => a.target), [`127.0.0.1:${other.port}`, "api.example.invalid:443", `http://127.0.0.1:${up.port}/`]);
  });

  test("the host list needs host:port pairs", () => {
    assert.deepEqual(parseHosts(" Model.Example:443 ,b.example:8443,"), ["model.example:443", "b.example:8443"]);
    assert.deepEqual(parseHosts(undefined), []);
    assert.throws(() => parseHosts("model.example"), /not host:port/);
  });
});

describe("omp command", () => {
  test("a trial runs omp with only the local tools and no MCP, extensions, LSP or web tools", () => {
    assert.deepEqual(ompArgs({ model: "hungerg-free", provider: "opencode-go", maxTimeS: 600 }, "p").slice(4, 6), ["--model", "opencode-go/hungerg-free"]);
    assert.deepEqual(ompArgs({ model: MODEL, provider: "openrouter", maxTimeS: 600 }, "p").slice(4, 6), ["--model", MODEL]);
    const args = ompArgs({ model: MODEL, maxTimeS: 600 }, "fix it");
    assert.ok(args.includes("--no-tools") && args.includes("--no-lsp") && args.includes("--offline"));
    const tools = args.find((a) => a.startsWith("--tools="))?.slice("--tools=".length).split(",");
    assert.deepEqual(tools, [...OMP_TOOLS]);
    for (const web of ["web_search", "eval", "find", "github", "lsp", "debug", "task", "wait"]) assert.ok(!tools?.includes(web), web);
    assert.equal(args.at(-1), "fix it");
  });

  test("the proxy variables are set in both cases, so curl and omp both use the proxy", () => {
    const env = proxyEnv(4321);
    for (const n of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]) assert.equal(env[n], "127.0.0.1:4321", n);
  });

  test("a sandboxed run refuses to start without the model hosts", { skip: NO_SANDBOX }, () => {
    const env = { RIG_EVAL_SWE_DIR: "/s", RIG_EVAL_ARTIFACTS: "/a", PATH: "/usr/bin:/bin", RIG_EVAL_OMP: "/usr/bin/true" };
    assert.throws(() => configFrom({ ledger: "/l", model: MODEL }, env, undefined), /missing RIG_EVAL_MODEL_HOSTS/);
    assert.deepEqual(configFrom({ ledger: "/l", model: MODEL }, { ...env, RIG_EVAL_MODEL_HOSTS: "m.example:443" }, undefined).modelHosts, ["m.example:443"]);
  });
});

describe("sandbox network", () => {
  test("sandbox-exec with the trial profile reaches the proxy port only: no other TCP port, IPv6 or unix socket, no osascript", { skip: NO_SANDBOX }, async () => {
    const w = world([]);
    const box = join(w.root, "box");
    mkdirSync(box, { recursive: true });
    const proxy = await stub();
    const other = await stub();
    const v6 = await stub("::1");
    const sock = join(w.root, "d.sock");
    const daemon = createServer((s) => s.on("error", () => {}).end("pong"));
    await new Promise<void>((done) => daemon.listen(sock, done));
    const profile = join(w.root, "p.sb");
    writeFileSync(profile, sandboxProfile({ box, readable: [], denyRead: [], writable: ["/dev"], proxyPort: proxy.port }));
    // Run sandbox-exec asynchronously: the stub servers live in this process and must answer while it runs.
    const sh = (cmd: string): Promise<number | null> => new Promise((done) => {
      const child = spawn("sandbox-exec", ["-f", profile, "/bin/sh", "-c", cmd]);
      child.on("close", (code: number | null) => done(code));
    });
    try {
      assert.equal(await sh(`/usr/bin/nc -z -w 3 127.0.0.1 ${proxy.port}`), 0, "the proxy port is reachable");
      assert.notEqual(await sh(`/usr/bin/nc -z -w 3 127.0.0.1 ${other.port}`), 0, "another loopback port is not");
      assert.notEqual(await sh(`/usr/bin/nc -z -w 3 ::1 ${v6.port}`), 0, "an IPv6 loopback port is not");
      assert.notEqual(await sh(`/usr/bin/nc -U -w 3 ${sock} </dev/null | grep -q pong`), 0, "a unix socket daemon is not");
      assert.notEqual(await sh("/usr/bin/osascript -e 1"), 0, "osascript does not run");
      // Both ports answer outside the sandbox, so each denial above comes from the profile.
      assert.equal(await direct(other.port, "127.0.0.1"), "pong");
      assert.equal(await direct(v6.port, "::1"), "pong");
    } finally {
      proxy.server.close();
      other.server.close();
      v6.server.close();
      daemon.close();
    }
  });

  test("a sandboxed trial sends curl through its own proxy, logs the denied CONNECT, and counts it in network_denied", { skip: NO_SANDBOX }, async () => {
    const w = world(["acme__app-1"]);
    buildRegistry(w.source, w.cfg.tasksDir);
    scenario(w.bin, { shell: "/usr/bin/curl -s -m 5 https://upstream.example.invalid/ >/dev/null 2>&1" });
    const content = readFileSync(join(w.cfg.tasksDir, "fx1", "task.json"), "utf8");
    const line = await runTrial({ ...w.cfg, sandbox: true, modelHosts: ["127.0.0.1:1"] }, {
      run: "2026-11-29-net", unit: "rule:sample", task: JSON.parse(content), taskSha: createHash("sha256").update(content).digest("hex"), arm: "none", trial: 1,
    });
    assert.equal(line.metrics.network_denied, 1);
    const log = join(w.cfg.artifacts, "2026-11-29-net", "fx1-none-1", "proxy.jsonl");
    assert.ok(existsSync(log));
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l).target), ["upstream.example.invalid:443"]);
  });

  test("a sandboxed trial gives omp a TMPDIR in the box and no view of /private/tmp", { skip: NO_SANDBOX || process.platform !== "darwin" }, async () => {
    const w = world(["acme__app-1"]);
    buildRegistry(w.source, w.cfg.tasksDir);
    scenario(w.bin, {
      shell: [
        'printf "tmp=%s\\n" "$(echo ok > "$TMPDIR/t" && cat "$TMPDIR/t")" > probe.txt',
        'case "$TMPDIR" in */fx1-none-1/box/tmp) echo tmpdir=box >> probe.txt ;; esac',
        "ls /private/tmp >/dev/null 2>&1 && echo tmp=listed >> probe.txt || echo tmp=hidden >> probe.txt",
      ].join("\n"),
    });
    const content = readFileSync(join(w.cfg.tasksDir, "fx1", "task.json"), "utf8");
    const line = await runTrial({ ...w.cfg, sandbox: true, modelHosts: ["127.0.0.1:1"] }, {
      run: "2026-11-29-net", unit: "rule:sample", task: JSON.parse(content), taskSha: createHash("sha256").update(content).digest("hex"), arm: "none", trial: 1,
    });
    assert.equal(line.outcome, "pass", JSON.stringify(line));
    const diff = readFileSync(join(w.cfg.artifacts, "2026-11-29-net", "fx1-none-1", "diff.patch"), "utf8");
    for (const want of ["+tmp=ok", "+tmpdir=box", "+tmp=hidden"]) assert.ok(diff.includes(want), `${want} in ${diff}`);
  });

  test("an unsandboxed trial has no proxy and records network_denied as null", async () => {
    const w = world(["acme__app-1"]);
    buildRegistry(w.source, w.cfg.tasksDir);
    scenario(w.bin, {});
    const content = readFileSync(join(w.cfg.tasksDir, "fx1", "task.json"), "utf8");
    const line = await runTrial(w.cfg, {
      run: "2026-11-29-net", unit: "rule:sample", task: JSON.parse(content), taskSha: createHash("sha256").update(content).digest("hex"), arm: "none", trial: 1,
    });
    assert.equal(line.metrics.network_denied, null);
  });
});
