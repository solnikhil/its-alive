// The api-morgue MCP server (Morgue_MCP, R8) on stdio, as registered in
// .kiro/settings/mcp.json. Run with `npm run --silent mcp:morgue` (checks the
// Node version first) or `node tools/mcp/server.ts`. Needs no secrets.
//
// stdout carries only MCP messages; diagnostics go to stderr. The server
// reads and writes the repository's catalog files (resurrect refreshes
// `packages/shared/src/catalog/fossils/`), wherever it is started from.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CATALOG_ENTRIES_FROM_ROOT, FOSSIL_DIR_FROM_ROOT } from "@its-alive/shared";
import { createMorgueServer } from "./morgue-server.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

const server = createMorgueServer({
  fossilDir: join(repoRoot, FOSSIL_DIR_FROM_ROOT),
  entriesPath: join(repoRoot, CATALOG_ENTRIES_FROM_ROOT),
});
await server.connect(new StdioServerTransport());
