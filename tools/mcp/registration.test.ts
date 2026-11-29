// .kiro/settings/mcp.json registers the api-morgue server (task 9.2, R8.1)
// with a command that exists and no secrets.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findOpenRouterKeys } from "../../scripts/lib/secret-scan.ts";
import { MORGUE_SERVER_NAME } from "./morgue-server.ts";
import { MORGUE_TOOL_NAMES } from "./tools.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const configText = readFileSync(join(repoRoot, ".kiro/settings/mcp.json"), "utf8");

interface ServerConfig {
  readonly command?: unknown;
  readonly args?: unknown;
  readonly env?: unknown;
  readonly url?: unknown;
  readonly headers?: unknown;
  readonly disabled?: unknown;
  readonly autoApprove?: unknown;
}

const config = JSON.parse(configText) as { readonly mcpServers?: Readonly<Record<string, ServerConfig>> };
const rootScripts = (JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { readonly scripts: Readonly<Record<string, string>> }).scripts;

describe(".kiro/settings/mcp.json", () => {
  it("registers api-morgue as a local stdio server started through the mcp:morgue npm script", () => {
    const server = config.mcpServers?.[MORGUE_SERVER_NAME];
    expect(server).toEqual({
      command: "npm",
      args: ["run", "--silent", "mcp:morgue"],
      disabled: false,
      autoApprove: ["list_apis", "inspect_api", "score_pair"],
    });
    expect(rootScripts["mcp:morgue"]).toBe("node scripts/check-node.ts && node tools/mcp/server.ts");
  });

  it("auto-approves only read-only tools, never resurrect (it writes files and calls upstream APIs)", () => {
    const approved = config.mcpServers?.[MORGUE_SERVER_NAME]?.autoApprove as readonly string[];
    for (const name of approved) expect(MORGUE_TOOL_NAMES).toContain(name);
    expect(approved).not.toContain("resurrect");
  });

  it("holds no secrets: no env, headers or URL on any server and no key pattern anywhere", () => {
    for (const server of Object.values(config.mcpServers ?? {})) {
      expect(server.env).toBeUndefined();
      expect(server.headers).toBeUndefined();
      expect(server.url).toBeUndefined();
    }
    expect(findOpenRouterKeys(configText)).toEqual([]);
    expect(configText).not.toMatch(/OPENROUTER|IP_SALT|\.env\b|\.dev\.vars|\$\{/);
  });
});
