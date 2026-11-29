// The api-morgue MCP server (Morgue_MCP, R8): registers the four tools of
// tools.ts on an McpServer from the official MCP TypeScript SDK. server.ts
// connects it to stdio; tests connect it to an in-memory client or spawn
// server.ts.
//
// Each tool answers with one text block and, on success, the same value as
// `structuredContent`, checked by the SDK against the tool's output schema
// on every call:
//
// - list_apis, inspect_api, score_pair: the value as pretty-printed JSON.
// - resurrect: exactly the report the Resurrect_Script CLI prints for the
//   entry (`formatReport`, R7.6, R8.4); `structuredContent` is the
//   RetestReport it was printed from.
//
// Errors (an unknown id, R8.6; the same id twice; a failed file write) come
// back as tool errors (`isError: true`) whose text is the message alone.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CATALOG_IDS, DATA_TYPE_TAGS, JOIN_TAGS, MOODS } from "@its-alive/shared";
import { formatReport } from "../lib/retest.ts";
import { Morgue, type MorgueOptions, type MorgueResult, type MorgueToolName } from "./tools.ts";

export const MORGUE_SERVER_NAME = "api-morgue";
export const MORGUE_SERVER_VERSION = "0.1.0";

// ---------------------------------------------------------------------------
// Output schemas, mirroring the types in tools.ts, retest.ts and the shared
// catalog types.

const idSchema = z.string();
const tagSchemas = {
  dataTypeTags: z.array(z.enum(DATA_TYPE_TAGS)),
  moodTags: z.array(z.enum(MOODS)),
  joinTags: z.array(z.enum(JOIN_TAGS)),
};
const creditLineSchema = z.object({ text: z.string(), link: z.string().optional() });
const capsSchema = z.record(z.string(), z.number().int().nonnegative());

const apiSummarySchema = z.object({ id: idSchema, name: z.string(), description: z.string(), ...tagSchemas, alive: z.boolean() });

const catalogEntrySchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  url: z.string(),
  fields: z.array(z.string()),
  trimRules: z.object({ maxItems: capsSchema.optional(), lastItems: capsSchema.optional() }).optional(),
  secondUrl: z.string(),
  allowedImageHosts: z.array(z.string()),
  creditLine: creditLineSchema,
  ...tagSchemas,
  alive: z.boolean(),
});

const fossilTestRequestSchema = z.object({ url: z.string(), httpStatus: z.number().int(), responseMs: z.number(), sha256: z.string() });
const deadTestRequestSchema = z.object({ url: z.string(), httpStatus: z.number().int().optional(), responseMs: z.number(), error: z.string().optional() });
const lastTestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("tested"),
    record: z.object({ entryId: idSchema, testedAt: z.string(), fossil: fossilTestRequestSchema, second: fossilTestRequestSchema }),
  }),
  z.object({
    kind: z.literal("dead"),
    record: z.object({ entryId: idSchema, testedAt: z.string(), fixed: deadTestRequestSchema, second: deadTestRequestSchema }),
  }),
]);

const requestReportSchema = z.discriminatedUnion("ok", [
  z.object({
    role: z.enum(["fixed", "second"]),
    url: z.string(),
    ok: z.literal(true),
    httpStatus: z.number().int(),
    responseMs: z.number(),
    sample: z.json(),
    sampleBytes: z.number().int(),
  }),
  z.object({
    role: z.enum(["fixed", "second"]),
    url: z.string(),
    ok: z.literal(false),
    httpStatus: z.number().int().optional(),
    responseMs: z.number(),
    error: z.string(),
  }),
]);

export const MORGUE_OUTPUT_SCHEMAS = {
  list_apis: z.object({ apis: z.array(apiSummarySchema) }),
  inspect_api: z.object({
    entry: catalogEntrySchema,
    fossil: z.json().nullable(),
    secondSample: z.json().nullable(),
    creditLine: creditLineSchema,
    lastTestedAt: z.string().nullable(),
    lastTest: lastTestSchema.nullable(),
  }),
  resurrect: z.object({
    entryId: idSchema,
    name: z.string(),
    testedAt: z.string(),
    requests: z.tuple([requestReportSchema, requestReportSchema]),
    aliveFlag: z.boolean(),
    retestAlive: z.boolean(),
    aliveFlagUpdated: z.boolean(),
    fossilRefreshed: z.boolean(),
    deadRecordWritten: z.boolean(),
    notes: z.array(z.string()),
    asExpected: z.boolean(),
  }),
  score_pair: z.object({
    a: idSchema,
    b: idSchema,
    score: z.number().int().min(0).max(100),
    reason: z.string(),
    workedExample: z.string().nullable(),
  }),
} as const satisfies Record<MorgueToolName, z.ZodType>;

// ---------------------------------------------------------------------------
// Results

function toolError(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function toolValue(value: Readonly<Record<string, unknown>>, text: string = JSON.stringify(value, null, 2)): CallToolResult {
  return { content: [{ type: "text", text }], structuredContent: { ...value } };
}

function fromResult<T>(result: MorgueResult<T>, toValue: (value: T) => CallToolResult): CallToolResult {
  return result.ok ? toValue(result.value) : toolError(result.error);
}

const ID_HELP = `A Catalog_Entry id: one of ${CATALOG_IDS.join(", ")}.`;

/** An McpServer with exactly the four api-morgue tools (R8.1), not yet connected to a transport. */
export function createMorgueServer(options: MorgueOptions): McpServer {
  const morgue = new Morgue(options);
  const server = new McpServer(
    { name: MORGUE_SERVER_NAME, version: MORGUE_SERVER_VERSION },
    {
      instructions:
        "The IT'S ALIVE! API catalog (the Morgue). list_apis lists every Catalog_Entry; inspect_api shows one entry with its " +
        "Fossil and last test; resurrect re-tests one entry live and refreshes its samples; score_pair scores two entries " +
        "with the Lab_App's Pair_Scorer and returns their Worked_Example.",
    },
  );

  server.registerTool(
    "list_apis",
    {
      title: "List the Catalog",
      description: "Every Catalog_Entry's id, name, one-line description, tags and alive flag (true for a Live_Card, false for a Dead_Card).",
      outputSchema: MORGUE_OUTPUT_SCHEMAS.list_apis,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => toolValue({ apis: morgue.listApis() }),
  );

  server.registerTool(
    "inspect_api",
    {
      title: "Inspect a Catalog_Entry",
      description:
        "One Catalog_Entry's full record, its Fossil and Second_Sample (null when the file does not exist, as for every Dead_Card), " +
        "its Credit_Line and its last test time and record.",
      inputSchema: { id: idSchema.describe(ID_HELP) },
      outputSchema: MORGUE_OUTPUT_SCHEMAS.inspect_api,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => fromResult(await morgue.inspectApi(id), (value) => toolValue({ ...value })),
  );

  server.registerTool(
    "resurrect",
    {
      title: "Re-test a Catalog_Entry live",
      description:
        "Runs the Resurrect_Script's re-test of one Catalog_Entry: fetches its fixed and second URLs live (4 s limit each), and " +
        "replaces its Fossil and Second_Sample only when both answer with every field. Returns the same report as " +
        "`npm run resurrect -- <id>`. The alive flag changes only when updateAlive is true.",
      inputSchema: {
        id: idSchema.describe(ID_HELP),
        updateAlive: z.boolean().optional().describe("Change the entry's alive flag in entries.ts to match the re-test (the CLI's --update-alive). Default false."),
      },
      outputSchema: MORGUE_OUTPUT_SCHEMAS.resurrect,
      // Writes the entry's sample files (and entries.ts with updateAlive) and calls the entry's upstream API.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ id, updateAlive }) => fromResult(await morgue.resurrect(id, updateAlive ?? false), (report) => toolValue({ ...report }, formatReport(report))),
  );

  server.registerTool(
    "score_pair",
    {
      title: "Score a Pair",
      description:
        "The Pair_Score (0 to 100) and one-sentence reason the Lab_App's Pair_Scorer gives two different Catalog_Entries, " +
        "and their stored Worked_Example (null when either is a Dead_Card).",
      inputSchema: { a: idSchema.describe(ID_HELP), b: idSchema.describe(ID_HELP) },
      outputSchema: MORGUE_OUTPUT_SCHEMAS.score_pair,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ a, b }) => fromResult(morgue.scorePair(a, b), (value) => toolValue({ ...value })),
  );

  return server;
}
