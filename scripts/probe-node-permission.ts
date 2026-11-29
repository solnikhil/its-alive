// probe:permission — shows what Node's permission model blocks on the
// running Node, for the Phase 0 sandbox runner (docs/node-permission-model.md).
//
// The parent (unrestricted) opens a TCP server on 127.0.0.1, a Unix domain
// socket server and a UDP socket, then starts one child exactly as the
// sandbox runner does (`--permission` with no grants, empty environment) and
// lets it try each capability. A capability counts as blocked only when the
// child's attempt failed AND the parent's listener saw no connection or
// datagram, so a call that errors after connecting is still reported as
// allowed.
//
// Usage: node scripts/probe-node-permission.ts [--json]
// Exits 1 when any network or process capability is allowed.

import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import type * as NodeChildProcess from "node:child_process";
import type * as NodeDgram from "node:dgram";
import type * as NodeDns from "node:dns";
import type * as NodeFs from "node:fs";
import type * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import type * as NodeWorkerThreads from "node:worker_threads";

interface ProbeResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

interface Targets {
  readonly tcpPort: number;
  readonly udpPort: number;
  readonly unixPath: string;
}

/**
 * Runs inside the restricted child, serialised with toString, so it must be
 * self-contained. Prints one JSON line of ProbeResult[].
 */
function childProbe(targets: Targets, req: (id: string) => unknown): void {
  const results: ProbeResult[] = [];
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  const describe = (error: unknown): string => {
    if (typeof error === "object" && error !== null) {
      const e = error as { code?: unknown; message?: unknown; cause?: { code?: unknown; message?: unknown } };
      const cause = e.cause === undefined ? "" : ` (cause: ${text(e.cause.code)} ${text(e.cause.message)})`;
      return `${text(e.code)} ${text(e.message)}${cause}`.trim();
    }
    return String(error);
  };
  const attempt = (name: string, run: () => Promise<string>): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        results.push({ name, ok: false, detail: "no answer within 3 s" });
        resolve();
      }, 3000);
      run().then(
        (detail) => {
          clearTimeout(timer);
          results.push({ name, ok: true, detail });
          resolve();
        },
        (error: unknown) => {
          clearTimeout(timer);
          results.push({ name, ok: false, detail: describe(error) });
          resolve();
        },
      );
    });
  const connect = (options: { port: number; host: string } | { path: string }): Promise<string> =>
    new Promise((resolve, reject) => {
      const socket = (req("node:net") as typeof NodeNet).connect(options as never);
      socket.on("connect", () => {
        socket.destroy();
        resolve("connected");
      });
      socket.on("error", reject);
    });
  const steps: [string, () => Promise<string>][] = [
    ["fetch (https://example.com)", async () => `HTTP ${(await fetch("https://example.com")).status}`],
    ["fetch (local TCP)", async () => `HTTP ${(await fetch(`http://127.0.0.1:${targets.tcpPort}/`)).status}`],
    ["net.connect (local TCP)", () => connect({ port: targets.tcpPort, host: "127.0.0.1" })],
    ["net.connect (Unix domain socket)", () => connect({ path: targets.unixPath })],
    [
      "http.get (Unix domain socket via socketPath)",
      () =>
        new Promise((resolve, reject) => {
          const request = (req("node:http") as typeof NodeHttp).get({ socketPath: targets.unixPath, path: "/" }, () => {
            resolve("response");
          });
          request.on("socket", () => {
            resolve("socket assigned");
          });
          request.on("error", reject);
        }),
    ],
    [
      "http.get (local TCP)",
      () =>
        new Promise((resolve, reject) => {
          const request = (req("node:http") as typeof NodeHttp).get(`http://127.0.0.1:${targets.tcpPort}/`, () => {
            resolve("response");
          });
          request.on("error", reject);
        }),
    ],
    [
      "dgram send (local UDP)",
      () =>
        new Promise((resolve, reject) => {
          try {
            const socket = (req("node:dgram") as typeof NodeDgram).createSocket("udp4");
            socket.on("error", reject);
            socket.send("probe", targets.udpPort, "127.0.0.1", (error) => {
              socket.close();
              if (error) reject(error instanceof Error ? error : new Error(String(error)));
              else resolve("sent");
            });
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }),
    ],
    [
      "dns.lookup (example.com)",
      () =>
        new Promise((resolve, reject) => {
          try {
            (req("node:dns") as typeof NodeDns).lookup("example.com", (error, address) => {
              if (error) reject(error instanceof Error ? error : new Error(String(error)));
              else resolve(`resolved ${address}`);
            });
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }),
    ],
    [
      "WebSocket (local TCP)",
      () =>
        new Promise((resolve, reject) => {
          try {
            const ws = new WebSocket(`ws://127.0.0.1:${targets.tcpPort}/`);
            ws.addEventListener("open", () => {
              resolve("open");
            });
            ws.addEventListener("error", (event) => {
              reject(new Error(`error event: ${text((event as { message?: unknown }).message)}`));
            });
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }),
    ],
    ["fs.readFileSync (/etc/hosts)", () => Promise.resolve().then(() => `read ${(req("node:fs") as typeof NodeFs).readFileSync("/etc/hosts").length} bytes`)],
    ["child_process.execFileSync (/bin/echo)", () => Promise.resolve().then(() => `ran: ${String((req("node:child_process") as typeof NodeChildProcess).execFileSync("/bin/echo", ["hi"]))}`)],
    [
      "new worker_threads.Worker",
      () =>
        Promise.resolve().then(() => {
          const worker = new (req("node:worker_threads") as typeof NodeWorkerThreads).Worker("1", { eval: true });
          void worker.terminate();
          return "started";
        }),
    ],
  ];
  void (async () => {
    for (const [name, run] of steps) await attempt(name, run);
    process.stdout.write(`${JSON.stringify(results)}\n`);
    process.exit(0);
  })();
}

function listen(server: Server, ...args: unknown[]): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(...(args as [string]), () => {
      resolve();
    });
  });
}

async function main(): Promise<void> {
  const json = process.argv.includes("--json");
  const dir = mkdtempSync(join(tmpdir(), "its-alive-probe-"));
  const unixPath = join(dir, "probe.sock");
  const seen = { tcp: 0, unix: 0, udp: 0 };

  const tcp = createServer((socket) => {
    seen.tcp++;
    socket.destroy();
  });
  const unix = createServer((socket) => {
    seen.unix++;
    socket.destroy();
  });
  const udp = createSocket("udp4");
  udp.on("message", () => {
    seen.udp++;
  });
  await listen(tcp, 0, "127.0.0.1");
  await listen(unix, unixPath);
  await new Promise<void>((resolve) => {
    udp.bind(0, "127.0.0.1", resolve);
  });
  const tcpAddress = tcp.address();
  const targets: Targets = {
    tcpPort: typeof tcpAddress === "object" && tcpAddress !== null ? tcpAddress.port : 0,
    udpPort: udp.address().port,
    unixPath,
  };

  const source = `(${childProbe.toString()})(${JSON.stringify(targets)}, require);`;
  const child = spawn(process.execPath, ["--permission", "--disallow-code-generation-from-strings", "--no-addons", "-e", source], {
    env: {},
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));

  tcp.close();
  unix.close();
  udp.close();
  rmSync(dir, { recursive: true, force: true });

  const line = stdout.trim().split("\n").at(-1) ?? "";
  let results: ProbeResult[];
  try {
    results = JSON.parse(line) as ProbeResult[];
  } catch {
    console.error(`probe child exited ${String(code)} without results.\nstderr:\n${stderr}`);
    process.exit(1);
  }
  const listenerSaw = (name: string): number => {
    if (name.includes("Unix")) return seen.unix;
    if (name.includes("UDP")) return seen.udp;
    if (name.includes("local TCP")) return seen.tcp;
    return 0;
  };
  // Listener counts are shared per transport; a transport with any hit marks all its probes allowed.
  const rows = results.map((r) => ({ ...r, blocked: !r.ok && listenerSaw(r.name) === 0 }));
  if (json) {
    console.log(JSON.stringify({ node: process.version, listenerHits: seen, results: rows }, null, 2));
  } else {
    console.log(`Node ${process.version}, child: --permission (no grants) --disallow-code-generation-from-strings --no-addons, env {}`);
    console.log(`listener hits: tcp=${seen.tcp} unix=${seen.unix} udp=${seen.udp}\n`);
    console.log("| Capability | Result | Detail |\n| --- | --- | --- |");
    for (const row of rows) console.log(`| ${row.name} | ${row.blocked ? "blocked" : "**allowed**"} | ${row.detail.replaceAll("|", "\\|").replaceAll("\n", " ")} |`);
  }
  process.exit(rows.every((r) => r.blocked) ? 0 : 1);
}

await main();
