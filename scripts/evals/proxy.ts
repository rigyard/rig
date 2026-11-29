// scripts/evals/proxy.ts — the allowlist forward proxy of one evals v2 trial (docs/design/evals-v2.md, appendix G).
//
// The trial sandbox lets omp open one TCP connection target: this proxy on 127.0.0.1. The proxy runs in the driver,
// outside the sandbox. It tunnels CONNECT only to the host:port pairs of RIG_EVAL_MODEL_HOSTS, answers every other
// CONNECT and every plain HTTP request with 403, and logs each attempt as one JSON line.

import { appendFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { connect, type Socket } from "node:net";

export type ProxyAttempt = { method: string; target: string; allowed: boolean };
export type Proxy = { port: number; attempts: ProxyAttempt[]; close: () => Promise<void> };

/** Parse RIG_EVAL_MODEL_HOSTS: comma-separated host:port pairs, host in lower case. Throws on a pair without a port. */
export function parseHosts(value: string | undefined): string[] {
  const hosts = (value ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const h of hosts) if (!/^[a-z0-9.-]+:\d{1,5}$/.test(h)) throw new Error(`RIG_EVAL_MODEL_HOSTS: ${h} is not host:port`);
  return hosts;
}

/** Start the proxy on 127.0.0.1 at a free port. Each attempt goes to `attempts` and, as a JSON line, to `log`. */
export function startProxy(allow: string[], log: string): Promise<Proxy> {
  const allowed = new Set(allow.map((h) => h.toLowerCase()));
  const attempts: ProxyAttempt[] = [];
  const sockets = new Set<Socket>();
  const record = (a: ProxyAttempt): void => {
    attempts.push(a);
    appendFileSync(log, `${JSON.stringify({ time: new Date().toISOString(), ...a })}\n`);
  };
  const server: Server = createServer((req, res) => {
    record({ method: req.method ?? "?", target: req.url ?? "", allowed: false });
    res.writeHead(403).end();
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  server.on("connect", (req: IncomingMessage, client: Socket, head: Buffer) => {
    const target = (req.url ?? "").toLowerCase();
    const ok = allowed.has(target);
    record({ method: "CONNECT", target, allowed: ok });
    client.on("error", () => client.destroy());
    if (!ok) {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const at = target.lastIndexOf(":");
    let open = false;
    const upstream = connect(Number(target.slice(at + 1)), target.slice(0, at), () => {
      open = true;
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on("close", () => sockets.delete(upstream));
    // After the 200 the client speaks TLS on this socket, so a late error closes it instead of writing a status line.
    upstream.on("error", () => (open ? client.destroy() : client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n")));
    client.on("close", () => upstream.destroy());
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      done({
        port, attempts,
        close: () => new Promise((closed) => {
          for (const s of sockets) s.destroy();
          server.close(() => closed());
        }),
      });
    });
  });
}
