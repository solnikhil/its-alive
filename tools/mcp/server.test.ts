// End to end: spawns the stdio server the way an MCP client does and speaks
// raw newline-delimited JSON-RPC to it, so the wire format is checked
// without the SDK's client.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { CATALOG, CATALOG_IDS, getWorkedExample, scorePair } from "@its-alive/shared";
import { unknownIdMessage } from "../lib/resurrect-cli.ts";
import { MORGUE_SERVER_NAME } from "./morgue-server.ts";
import { MORGUE_TOOL_NAMES } from "./tools.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code: number; readonly message: string };
}

/** A spawned server with a line reader over its stdout. */
class StdioPeer {
  readonly child: ChildProcessWithoutNullStreams;
  readonly #waiting = new Map<number, (response: JsonRpcResponse) => void>();
  /** Every stdout line, parsed; anything that is not a JSON-RPC message fails the test. */
  readonly lines: unknown[] = [];
  stderr = "";
  #buffer = "";
  #nextId = 1;
  readonly exited: Promise<number | null>;

  constructor(command: string, args: readonly string[]) {
    const env = { ...process.env };
    // NODE_USE_SYSTEM_CA makes some machines print a certificate error from child Node processes; the server needs no CA store.
    delete env.NODE_USE_SYSTEM_CA;
    this.child = spawn(command, args, { cwd: repoRoot, env, stdio: ["pipe", "pipe", "pipe"] });
    this.exited = new Promise((resolve) => this.child.on("exit", (code) => { resolve(code); }));
    this.child.stderr.setEncoding("utf8").on("data", (chunk: string) => (this.stderr += chunk));
    this.child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      this.#buffer += chunk;
      for (let end = this.#buffer.indexOf("\n"); end >= 0; end = this.#buffer.indexOf("\n")) {
        const line = this.#buffer.slice(0, end);
        this.#buffer = this.#buffer.slice(end + 1);
        const message = JSON.parse(line) as JsonRpcResponse;
        this.lines.push(message);
        this.#waiting.get(message.id)?.(message);
        this.#waiting.delete(message.id);
      }
    });
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<JsonRpcResponse> {
    const id = this.#nextId++;
    const response = new Promise<JsonRpcResponse>((resolve, reject) => {
      this.#waiting.set(id, resolve);
      void this.exited.then((code) => { reject(new Error(`server exited (${String(code)}) before answering ${method}; stderr: ${this.stderr}`)); });
    });
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return response;
  }

  notify(method: string): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  async initialize(): Promise<JsonRpcResponse> {
    const response = await this.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "server-test", version: "0.0.0" },
    });
    this.notify("notifications/initialized");
    return response;
  }

  /** Closes stdin, as a client does on shutdown, and waits for the exit code. */
  async close(): Promise<number | null> {
    this.child.stdin.end();
    return this.exited;
  }
}

const peers: StdioPeer[] = [];
function start(command: string, args: readonly string[]): StdioPeer {
  const peer = new StdioPeer(command, args);
  peers.push(peer);
  return peer;
}

afterEach(() => {
  for (const peer of peers.splice(0)) if (peer.child.exitCode === null) peer.child.kill();
});

interface ToolList {
  readonly tools: readonly { readonly name: string }[];
}
interface ToolCall {
  readonly content: readonly { readonly type: string; readonly text: string }[];
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

describe("node tools/mcp/server.ts over stdio", () => {
  it("answers initialize, tools/list and tools/call score_pair, prints only JSON-RPC on stdout and exits 0 when stdin closes", async () => {
    const peer = start(process.execPath, ["tools/mcp/server.ts"]);

    const init = await peer.initialize();
    expect(init.error).toBeUndefined();
    expect(init.result).toMatchObject({ protocolVersion: "2025-11-25", serverInfo: { name: MORGUE_SERVER_NAME }, capabilities: { tools: {} } });

    const list = await peer.request("tools/list");
    expect((list.result as unknown as ToolList).tools.map((tool) => tool.name)).toEqual([...MORGUE_TOOL_NAMES]);

    const [a, b] = CATALOG.filter((e) => e.alive);
    if (a === undefined || b === undefined) throw new Error("test setup: need two Live_Cards");
    const scored = (await peer.request("tools/call", { name: "score_pair", arguments: { a: a.id, b: b.id } })).result as unknown as ToolCall;
    expect(scored.isError).toBeFalsy();
    expect(scored.structuredContent).toEqual({ a: a.id, b: b.id, ...scorePair(a, b), workedExample: getWorkedExample(a.id, b.id) });

    const unknown = (await peer.request("tools/call", { name: "inspect_api", arguments: { id: "nope" } })).result as unknown as ToolCall;
    expect(unknown).toEqual({ content: [{ type: "text", text: unknownIdMessage("nope") }], isError: true });
    expect(unknown.content[0]?.text).toContain(CATALOG_IDS.join(", "));

    expect(await peer.close()).toBe(0);
    expect(peer.lines).toHaveLength(4);
    expect(peer.stderr).toBe("");
  });

  it("answers an unknown method with a JSON-RPC error and keeps serving", async () => {
    const peer = start(process.execPath, ["tools/mcp/server.ts"]);
    await peer.initialize();
    const response = await peer.request("no/such/method");
    expect(response.error?.code).toBe(-32601);
    const list = await peer.request("tools/list");
    expect((list.result as unknown as ToolList).tools).toHaveLength(4);
    expect(await peer.close()).toBe(0);
  });
});

describe("npm run --silent mcp:morgue (the .kiro/settings/mcp.json command)", () => {
  it("checks the Node version, then serves MCP on a clean stdout", async () => {
    const peer = start("npm", ["run", "--silent", "mcp:morgue"]);
    const init = await peer.initialize();
    expect(init.result).toMatchObject({ serverInfo: { name: MORGUE_SERVER_NAME } });
    const list = await peer.request("tools/list");
    expect((list.result as unknown as ToolList).tools.map((tool) => tool.name)).toEqual([...MORGUE_TOOL_NAMES]);
    expect(await peer.close()).toBe(0);
    expect(peer.lines).toHaveLength(2);
  }, 20_000);
});
