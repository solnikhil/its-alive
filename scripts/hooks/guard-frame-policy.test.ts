// The PreToolUse hook as Kiro runs it (task 13.3): the hook file's own
// command, in the project root, with the tool call JSON on stdin. Exit 2 with
// the reason on stderr blocks the call; exit 0 with no output lets it run.
// The command runs in the platform shell (`shell: true`: /bin/sh on POSIX,
// cmd.exe on Windows), so these tests also show the hook works on Windows.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { framePolicyFor } from "../../packages/frame/src/frame-policy.ts";

const root = join(import.meta.dirname, "../..");
const hookFile = JSON.parse(readFileSync(join(root, ".kiro/hooks/guard-frame-policy.json"), "utf8")) as {
  version: string;
  hooks: { name: string; trigger: string; matcher: string; action: { type: string; command: string }; timeout: number }[];
};
const hook = hookFile.hooks[0];

function run(toolName: string, toolInput: Record<string, unknown>): { status: number | null; stdout: string; stderr: string } {
  const input = JSON.stringify({ hook_event_name: "PreToolUse", cwd: root, session_id: "test", tool_name: toolName, tool_input: toolInput });
  const env = { ...process.env };
  delete env.NODE_USE_SYSTEM_CA;
  const result = runHookCommand(input, env);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The hook's command in the platform shell, as a hook runner starts it: /bin/sh -c on POSIX, cmd.exe /d /s /c on Windows. */
function runHookCommand(input: string, env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(hook?.action.command ?? "false", { shell: true, cwd: root, input, encoding: "utf8", env });
}

describe(".kiro/hooks/guard-frame-policy.json", () => {
  it("is one v1 PreToolUse command hook on the file write tools, behind the Node check", () => {
    expect(hookFile.version).toBe("v1");
    expect(hookFile.hooks).toHaveLength(1);
    expect(hook).toMatchObject({ trigger: "PreToolUse", matcher: "write", action: { type: "command" } });
    expect(hook?.action.command).toBe("npm run --silent check:node && npm run --silent hook:guard-frame-policy");
    expect(hook?.action.command.startsWith("npm run --silent check:node &&")).toBe(true);
  });
});

// Each run starts npm twice; on Windows under a loaded suite that alone can pass 5 s.
describe("the hook command", { timeout: 30_000 }, () => {
  it("exits 2 with the reason on stderr for a loosening write", () => {
    const result = run("str_replace", { path: "public/_headers", oldStr: "connect-src 'none'", newStr: "connect-src 'self'" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("guard-frame-policy: blocked this write to public/_headers.");
    expect(result.stderr).toContain(`Frame_Policy on /frame: extra token 'self' in "connect-src"`);
    expect(result.stdout).toBe("");
  });

  it("exits 2 when allow-same-origin is added to the Page's iframe", () => {
    const result = run("fs_write", {
      path: join(root, "packages/page/src/run/frame-host.ts"),
      text: readFileSync(join(root, "packages/page/src/run/frame-host.ts"), "utf8").replace('sandbox: "allow-scripts"', 'sandbox: "allow-scripts allow-same-origin"'),
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("adds the sandbox token allow-same-origin");
  });

  it("exits 0 with no output for a hash-only update and for unrelated writes", () => {
    const current = /Content-Security-Policy: (sandbox.*)$/m.exec(readFileSync(join(root, "public/_headers"), "utf8"))?.[1] ?? "";
    const hashOnly = run("str_replace", { path: "public/_headers", oldStr: current, newStr: framePolicyFor(`sha256-${"S".repeat(43)}=`, `sha256-${"T".repeat(43)}=`) });
    expect(hashOnly).toEqual({ status: 0, stdout: "", stderr: "" });
    expect(run("fs_write", { path: "docs/notes.md", text: "allow-same-origin" })).toEqual({ status: 0, stdout: "", stderr: "" });
  });

  it("blocks when stdin is not a tool call", () => {
    const result = runHookCommand("");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("the guard could not read the tool call");
  });
});
