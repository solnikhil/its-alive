// The api-morgue tools over the MCP protocol, through the official SDK's
// client and an in-memory transport pair. server.test.ts covers the stdio
// entry point as a child process.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CATALOG, CATALOG_ENTRIES_FROM_ROOT, FOSSIL_DIR_FROM_ROOT, getCatalogEntry, getWorkedExample, scorePair, type CatalogEntry } from "@its-alive/shared";
import { unknownIdMessage } from "../lib/resurrect-cli.ts";
import { formatReport, type Clock, type RetestReport } from "../lib/retest.ts";
import { createMorgueServer, MORGUE_SERVER_NAME, MORGUE_SERVER_VERSION } from "./morgue-server.ts";
import { Morgue, MORGUE_TOOL_NAMES, type MorgueOptions } from "./tools.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const repoOptions: MorgueOptions = { fossilDir: join(repoRoot, FOSSIL_DIR_FROM_ROOT), entriesPath: join(repoRoot, CATALOG_ENTRIES_FROM_ROOT) };

function fakeClock(): Clock {
  let t = 0;
  return {
    now: () => new Date("2026-11-29T12:00:00.000Z"),
    monotonicMs: () => t,
    sleep: (ms) => {
      t += ms;
      return Promise.resolve();
    },
  };
}

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`test setup: no entry ${id}`);
  return found;
}

const dog = entry("dog-ceo");
const dogFetch: typeof fetch = (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const breed = url === dog.url ? "beagle" : "pug";
  return Promise.resolve(new Response(JSON.stringify({ message: `https://images.dog.ceo/breeds/${breed}/1.jpg`, status: "success" }), { status: 200 }));
};

const clients: Client[] = [];

async function connect(options: MorgueOptions = repoOptions): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createMorgueServer(options).connect(serverTransport);
  const client = new Client({ name: "morgue-server-test", version: "0.0.0" });
  await client.connect(clientTransport);
  clients.push(client);
  return client;
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

function text(result: CallToolResult): string {
  expect(result.content).toHaveLength(1);
  const [block] = result.content;
  if (block?.type !== "text") throw new Error(`expected one text block, got ${JSON.stringify(result.content)}`);
  return block.text;
}

/** A successful result's structured value, checked to equal its JSON text block. */
function jsonValue(result: CallToolResult): unknown {
  expect(result.isError).toBeFalsy();
  expect(JSON.parse(text(result))).toEqual(result.structuredContent);
  return result.structuredContent;
}

function expectToolError(result: CallToolResult, message: string): void {
  expect(result.isError).toBe(true);
  expect(text(result)).toBe(message);
  expect(result.structuredContent).toBeUndefined();
}

describe("the api-morgue server", () => {
  it("introduces itself as api-morgue", async () => {
    const client = await connect();
    expect(client.getServerVersion()).toEqual({ name: MORGUE_SERVER_NAME, version: MORGUE_SERVER_VERSION });
    expect(client.getServerCapabilities()?.tools).toBeDefined();
  });

  it("lists exactly list_apis, inspect_api, resurrect and score_pair (R8.1), each with input and output schemas", async () => {
    const { tools } = await (await connect()).listTools();
    expect(tools.map((tool) => tool.name)).toEqual([...MORGUE_TOOL_NAMES]);
    for (const tool of tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.outputSchema?.type).toBe("object");
    }
    const required = Object.fromEntries(tools.map((tool) => [tool.name, tool.inputSchema.required ?? []]));
    expect(required).toEqual({ list_apis: [], inspect_api: ["id"], resurrect: ["id"], score_pair: ["a", "b"] });
    const readOnly = Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint]));
    expect(readOnly).toEqual({ list_apis: true, inspect_api: true, resurrect: false, score_pair: true });
  });

  it("list_apis returns every Catalog_Entry's summary (R8.2)", async () => {
    const value = jsonValue(await call(await connect(), "list_apis", {}));
    expect(value).toEqual({ apis: JSON.parse(JSON.stringify(new Morgue(repoOptions).listApis())) as unknown });
    expect((value as { readonly apis: readonly unknown[] }).apis).toHaveLength(CATALOG.length);
  });

  it("inspect_api returns the record, samples, Credit_Line and last test of every entry (R8.3)", async () => {
    const client = await connect();
    const morgue = new Morgue(repoOptions);
    for (const source of CATALOG) {
      const value = jsonValue(await call(client, "inspect_api", { id: source.id }));
      const expected = await morgue.inspectApi(source.id);
      if (!expected.ok) throw new Error(expected.error);
      expect(value).toEqual(JSON.parse(JSON.stringify(expected.value)) as unknown);
      expect(value).toMatchObject({ entry: { id: source.id }, creditLine: source.creditLine, lastTestedAt: expect.any(String) as unknown });
    }
  });

  it("score_pair equals the shared Pair_Scorer and Worked_Examples for all 66 live Pairs (R8.5)", async () => {
    const client = await connect();
    const live = CATALOG.filter((e) => e.alive);
    let pairs = 0;
    for (const [i, a] of live.entries()) {
      for (const b of live.slice(i + 1)) {
        const { score, reason } = scorePair(a, b);
        const value = jsonValue(await call(client, "score_pair", { a: a.id, b: b.id }));
        expect(value).toEqual({ a: a.id, b: b.id, score, reason, workedExample: getWorkedExample(a.id, b.id) });
        pairs += 1;
      }
    }
    expect(pairs).toBe(66);
  });

  it("score_pair gives a Dead_Card Pair a null Worked_Example", async () => {
    const [a, b] = [entry("spacex"), entry("dog-ceo")];
    const value = jsonValue(await call(await connect(), "score_pair", { a: a.id, b: b.id }));
    expect(value).toEqual({ a: a.id, b: b.id, ...scorePair(a, b), workedExample: null });
  });

  it("resurrect returns the CLI's printed report as text and the RetestReport as structured content (R8.4)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "morgue-server-"));
    try {
      const client = await connect({ fossilDir: dir, entriesPath: join(dir, "no-entries.ts"), fetch: dogFetch, clock: fakeClock() });
      const result = await call(client, "resurrect", { id: "dog-ceo" });
      expect(result.isError).toBeFalsy();
      const report = result.structuredContent as unknown as RetestReport;
      expect(text(result)).toBe(formatReport(report));
      expect(report).toMatchObject({ entryId: "dog-ceo", fossilRefreshed: true, aliveFlagUpdated: false, asExpected: true });
      expect(text(result)).toContain("Fossil refreshed: yes");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns a tool error naming an unknown id and listing valid ids from every tool that takes ids (R8.6)", async () => {
    const client = await connect({ ...repoOptions, fetch: () => Promise.reject(new Error("no request expected")) });
    expectToolError(await call(client, "inspect_api", { id: "nope" }), unknownIdMessage("nope"));
    expectToolError(await call(client, "resurrect", { id: "nope" }), unknownIdMessage("nope"));
    expectToolError(await call(client, "score_pair", { a: "dog-ceo", b: "nope" }), unknownIdMessage("nope"));
    expectToolError(await call(client, "score_pair", { a: "nope", b: "dog-ceo" }), unknownIdMessage("nope"));
  });

  it("returns a tool error for the same id twice", async () => {
    expectToolError(await call(await connect(), "score_pair", { a: "dog-ceo", b: "dog-ceo" }), 'score_pair needs two different Catalog_Entry ids; got "dog-ceo" twice');
  });

  it("returns a tool error for arguments that do not match the input schema", async () => {
    const client = await connect();
    for (const [name, args] of [
      ["inspect_api", {}],
      ["inspect_api", { id: 7 }],
      ["score_pair", { a: "dog-ceo" }],
      ["resurrect", { id: "dog-ceo", updateAlive: "yes" }],
    ] as const) {
      const result = await call(client, name, args);
      expect(result.isError).toBe(true);
      expect(text(result)).toContain(`Invalid arguments for tool ${name}`);
    }
  });
});

describe("a failing resurrect", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "morgue-server-fail-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("comes back as a tool error with the real error text", async () => {
    await writeFile(join(dir, "blocker"), "");
    const client = await connect({ fossilDir: join(dir, "blocker", "fossils"), entriesPath: join(dir, "no-entries.ts"), fetch: dogFetch, clock: fakeClock() });
    const result = await call(client, "resurrect", { id: "dog-ceo" });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/ENOTDIR|EEXIST/);
  });
});
