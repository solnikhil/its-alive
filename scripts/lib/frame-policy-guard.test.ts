// Task 13.4: the frame-policy guard (scripts/lib/frame-policy-guard.ts)
// blocks every loosening edit of the committed sandbox files and lets
// hash-only and unrelated edits through. Each case is a real PreToolUse
// input against the real file contents of this checkout.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { framePolicyFor } from "../../packages/frame/src/frame-policy.ts";
import { withFrameHashes } from "./frame-delivery.ts";
import { GUARD_EXIT_ALLOW, GUARD_EXIT_BLOCK, decide, guardedKind, resultingContent, type GuardDecision } from "./frame-policy-guard.ts";

const root = join(import.meta.dirname, "../..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
const HEADERS = read("public/_headers");
const NEW_HASHES = { script: `sha256-${"S".repeat(43)}=`, style: `sha256-${"T".repeat(43)}=` };

/** The guard's decision for one tool call against this checkout (files read from disk, writes never performed). */
function guard(toolName: string, toolInput: Record<string, unknown>, overrides: Record<string, string | undefined> = {}): GuardDecision {
  const stdin = JSON.stringify({ hook_event_name: "PreToolUse", cwd: root, session_id: "test", tool_name: toolName, tool_input: toolInput });
  return decide(stdin, {
    root,
    cwd: root,
    readFile: (path) => {
      const rel = path.slice(root.length + 1);
      if (rel in overrides) return overrides[rel];
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
  });
}

const replace = (path: string, oldStr: string, newStr: string): GuardDecision => guard("str_replace", { path, oldStr, newStr });
const write = (path: string, text: string): GuardDecision => guard("fs_write", { path, text });

function expectBlocked(decision: GuardDecision, reason: string | RegExp): void {
  expect(decision.exitCode).toBe(GUARD_EXIT_BLOCK);
  expect(decision.message).toMatch(/^guard-frame-policy: blocked this write/);
  if (typeof reason === "string") expect(decision.message).toContain(reason);
  else expect(decision.message).toMatch(reason);
}

function expectAllowed(decision: GuardDecision): void {
  expect(decision).toEqual({ exitCode: GUARD_EXIT_ALLOW, message: "" });
}

describe("public/_headers", () => {
  it("allows a hash-only update, as a str_replace or as a full write (csp:update)", () => {
    const current = /Content-Security-Policy: (sandbox.*)$/m.exec(HEADERS)?.[1] ?? "";
    expectAllowed(replace("public/_headers", current, framePolicyFor(NEW_HASHES.script, NEW_HASHES.style)));
    expectAllowed(write("public/_headers", withFrameHashes(HEADERS, NEW_HASHES)));
    expectAllowed(write(join(root, "public/_headers"), withFrameHashes(HEADERS, NEW_HASHES)));
  });

  it("blocks an extra sandbox token", () => {
    expectBlocked(replace("public/_headers", "sandbox allow-scripts;", "sandbox allow-scripts allow-popups;"), "adds the sandbox token allow-popups");
  });

  it("blocks allow-same-origin", () => {
    const decision = replace("public/_headers", "sandbox allow-scripts;", "sandbox allow-scripts allow-same-origin;");
    expectBlocked(decision, "adds the sandbox token allow-same-origin (only allow-scripts is allowed)");
    expectBlocked(decision, `Frame_Policy on /frame: extra token allow-same-origin in "sandbox"`);
  });

  it("blocks an extra policy token", () => {
    expectBlocked(replace("public/_headers", "script-src 'sha256-", "script-src 'unsafe-eval' 'sha256-"), `extra token 'unsafe-eval' in "script-src"`);
    expectBlocked(replace("public/_headers", "img-src data:;", "img-src data: https:;"), `extra token https: in "img-src"`);
  });

  it("blocks a relaxed connect-src", () => {
    const decision = replace("public/_headers", "connect-src 'none'", "connect-src 'self'");
    expectBlocked(decision, `extra token 'self' in "connect-src"`);
    expectBlocked(decision, `missing token 'none' in "connect-src"`);
  });

  it("blocks a removed directive", () => {
    expectBlocked(replace("public/_headers", "; media-src 'none'", ""), `missing directive "media-src"`);
  });

  it("blocks removing the detach, which would join the app CSP onto the Frame_Policy", () => {
    expectBlocked(replace("public/_headers", "  ! Content-Security-Policy\n", ""), /more than one Content-Security-Policy reaches \/frame/);
  });

  it("blocks removing or changing another header the frame path carries", () => {
    expectBlocked(replace("public/_headers", "  Cross-Origin-Embedder-Policy: require-corp\n", ""), `removes or changes the /frame header "cross-origin-embedder-policy: require-corp"`);
    expectBlocked(replace("public/_headers", "/frame\n", "/frame\n  Access-Control-Allow-Origin: *\n"), `adds the /frame header "access-control-allow-origin: *"`);
  });

  it("blocks deleting the file", () => {
    expectBlocked(guard("delete_file", { path: "public/_headers" }), "deletes public/_headers, a guarded sandbox file");
  });

  it("allows an edit of the app CSP that leaves the frame path alone", () => {
    expectAllowed(replace("public/_headers", "manifest-src 'self'; ", ""));
    expectAllowed(replace("public/_headers", "# Response headers", "# The response headers"));
  });
});

describe("the Page's frame host", () => {
  const path = "packages/page/src/run/frame-host.ts";

  it("blocks an extra sandbox token and allow-same-origin", () => {
    expectBlocked(replace(path, 'sandbox: "allow-scripts"', 'sandbox: "allow-scripts allow-same-origin"'), "adds the sandbox token allow-same-origin");
    expectBlocked(replace(path, 'sandbox: "allow-scripts"', 'sandbox: "allow-scripts allow-forms"'), /extra sandbox token "allow-forms" in the iframe/);
  });

  it("blocks a permission-granting attribute and a changed referrer policy", () => {
    expectBlocked(replace(path, "title,\n", 'title,\n    allow: "camera",\n'), `the iframe has the attribute "allow"`);
    expectBlocked(replace(path, 'referrerPolicy: "no-referrer"', 'referrerPolicy: "origin"'), `the iframe's referrerpolicy must be the literal "no-referrer"`);
  });

  it("allows an edit that keeps the embed exact", () => {
    expectAllowed(replace(path, "/** Accessible name of the frame. */", "/** The frame's accessible name. */"));
  });
});

describe("Harness stubs", () => {
  it("blocks removing a name from the stub lists", () => {
    expectBlocked(replace("packages/shared/src/harness-protocol.ts", '    "fetch",\n', ""), "removes the Harness stub for fetch (from HARNESS_STUBBED_GLOBALS)");
    expectBlocked(replace("packages/shared/src/harness-protocol.ts", '"Function", "AsyncFunction", ', '"Function", '), "removes the Harness stub for AsyncFunction (from HARNESS_STUBBED_FUNCTION_CONSTRUCTORS)");
  });

  it("allows adding a stub", () => {
    expectAllowed(replace("packages/shared/src/harness-protocol.ts", '    "fetch",\n', '    "fetch",\n    "fetchLater",\n'));
  });

  it("blocks removing the code that installs a stub", () => {
    const harness = read("packages/frame/src/harness.ts");
    const install = /^ {4}if \(!stub\(G, name, reason\)\) problem\(.*\);\n/m.exec(harness)?.[0];
    expect(install).toBeDefined();
    expectBlocked(replace("packages/frame/src/harness.ts", install ?? "", ""), /removes a Harness stub: stub is used \d+ time\(s\), was \d+/);
  });
});

describe("the watchdog", () => {
  it("blocks lengthening HARNESS_LIMITS.executionTimeoutMs, allows shortening it", () => {
    expectBlocked(replace("packages/shared/src/creature-contract.ts", "executionTimeoutMs: 10_000", "executionTimeoutMs: 20_000"), "lengthens the watchdog: executionTimeoutMs = 20000 ms, the limit is 10000 ms (R16.5)");
    expectAllowed(replace("packages/shared/src/creature-contract.ts", "executionTimeoutMs: 10_000", "executionTimeoutMs: 5_000"));
  });

  it("blocks lengthening or removing the frame's watchdog", () => {
    expectBlocked(replace("packages/frame/src/runtime.ts", "= HARNESS_LIMITS.executionTimeoutMs;", "= 30_000;"), "lengthens the watchdog: FRAME_WATCHDOG_MS = 30000 ms");
    expectBlocked(replace("packages/frame/src/runtime.ts", "= HARNESS_LIMITS.executionTimeoutMs;", "= HARNESS_LIMITS.executionTimeoutMs * 3;"), "sets the watchdog FRAME_WATCHDOG_MS to HARNESS_LIMITS.executionTimeoutMs * 3");
    const declaration = /^export const FRAME_WATCHDOG_MS.*\n/m.exec(read("packages/frame/src/runtime.ts"))?.[0] ?? "";
    expectBlocked(replace("packages/frame/src/runtime.ts", declaration, ""), "removes the watchdog FRAME_WATCHDOG_MS");
  });

  it("blocks lengthening the Node runner's watchdog or dropping its use", () => {
    expectBlocked(
      replace("tools/phase0/sandbox-runner.ts", "SANDBOX_TIMEOUT_MS: number = HARNESS_LIMITS.executionTimeoutMs", "SANDBOX_TIMEOUT_MS: number = 60_000"),
      "lengthens the watchdog: SANDBOX_TIMEOUT_MS = 60000 ms",
    );
    const runner = read("tools/phase0/sandbox-runner.ts");
    const use = /^.*clearTimeout\(watchdog\);\n/m.exec(runner)?.[0] ?? "";
    expect(use).not.toBe("");
    expectBlocked(replace("tools/phase0/sandbox-runner.ts", use, ""), /removes a use of the watchdog watchdog/);
  });
});

describe("the frame package", () => {
  it("blocks changing the Frame_Policy template or the sandbox constant", () => {
    expectBlocked(replace("packages/frame/src/frame-policy.ts", "connect-src 'none'; worker-src", "connect-src 'self'; worker-src"), /changes FRAME_POLICY_TEMPLATE from "sandbox allow-scripts;/);
    expectBlocked(replace("packages/frame/src/frame-policy.ts", 'FRAME_SANDBOX = "allow-scripts"', 'FRAME_SANDBOX = "allow-scripts allow-modals"'), "adds the sandbox token allow-modals");
  });

  it("allows ordinary frame edits; the build's CSP check then asks for csp:update", () => {
    expectAllowed(replace("packages/frame/src/frame.css", "margin: 0;", "margin: 0;\n  overflow: hidden;"));
    expectAllowed(replace("packages/frame/src/runtime.ts", "/** Starts the runtime: posts", "/** Starts the frame runtime: posts"));
    expectAllowed(write("packages/frame/src/renderer.ts", "export const RENDERER = 1;\n"));
  });

  it("does not guard tests or build output", () => {
    expectAllowed(write("packages/frame/src/node-tests/x.test.ts", 'const s = "allow-same-origin";\n'));
    expectAllowed(write("packages/frame/dist/frame.html", "<p>allow-same-origin</p>"));
  });

  it("ignores sandbox tokens in comments", () => {
    expectAllowed(replace("packages/frame/src/runtime.ts", "// The Locked_Frame runtime:", "// Never allow-same-origin here. The Locked_Frame runtime:"));
  });
});

describe("tool input shapes", () => {
  const path = "public/_headers";
  const bad = { old: "connect-src 'none'", new: "connect-src *" };

  it("reads str_replace-style edits under every common key name", () => {
    expectBlocked(guard("str_replace_based_edit_tool", { command: "str_replace", path, old_str: bad.old, new_str: bad.new }), `extra token * in "connect-src"`);
    expectBlocked(guard("Edit", { file_path: path, old_string: bad.old, new_string: bad.new }), `extra token * in "connect-src"`);
    expectBlocked(guard("MultiEdit", { file_path: path, edits: [{ old_string: "# Response", new_string: "# The response" }, { old_string: bad.old, new_string: bad.new }] }), `extra token * in "connect-src"`);
  });

  it("reads appends and inserts", () => {
    expectBlocked(guard("fs_append", { path, text: "\n/frame\n  Content-Security-Policy: default-src *\n" }), /more than one Content-Security-Policy reaches \/frame/);
    const frameLine = HEADERS.split("\n").indexOf("/frame") + 1;
    expectBlocked(guard("str_replace_based_edit_tool", { command: "insert", path, insert_line: frameLine, new_str: "  X-Extra: 1" }), `adds the /frame header "x-extra: 1"`);
    // A second /frame rule replaces the first one's headers at the first one's position (Cloudflare's behaviour).
    expectBlocked(guard("str_replace_based_edit_tool", { command: "insert", path, insert_line: 1, new_str: "/frame\n  X-Extra: 1" }), "a second rule for /frame");
  });

  it("checks both outcomes when a single replace matches more than once", () => {
    expect(resultingContent({ toolName: "str_replace", toolInput: { path: "x", oldStr: "a", newStr: "b" }, cwd: undefined }, "a a")).toEqual({ kind: "result", contents: ["b a", "b b"] });
    expect(resultingContent({ toolName: "str_replace", toolInput: { path: "x", oldStr: "a", newStr: "b", replace_all: true }, cwd: undefined }, "a a")).toEqual({ kind: "result", contents: ["b b"] });
  });

  it("allows an edit that cannot apply (the tool will fail and write nothing)", () => {
    expectAllowed(replace(path, "text that is not in the file", "connect-src *"));
    expectAllowed(guard("str_replace", { path: "packages/frame/src/missing.ts", oldStr: "a", newStr: "b" }));
  });

  it("blocks a guarded write whose result it cannot compute", () => {
    expectBlocked(guard("fs_write", { path, patch: "@@ -1 +1 @@" }), "the guard does not know how fs_write changes a file, so the guard cannot check the result");
    expectBlocked(guard("apply_patch", { input: "*** Update File: public/_headers\n-connect-src 'none'\n+connect-src *" }), "names a guarded sandbox file in an input shape the guard does not know");
  });

  it("blocks input it cannot read", () => {
    const environment = { root, cwd: root, readFile: () => undefined };
    expect(decide("not json", environment).exitCode).toBe(GUARD_EXIT_BLOCK);
    expect(decide(JSON.stringify({ hook_event_name: "PostToolUse", tool_name: "fs_write", tool_input: {} }), environment).message).toContain('hook input is for "PostToolUse", expected PreToolUse');
    expect(decide(JSON.stringify({ tool_name: "fs_write" }), environment).message).toContain("hook input has no tool_input object");
  });

  it("allows writes outside the guarded files and outside the repository", () => {
    expectAllowed(write("README.md", "allow-same-origin"));
    expectAllowed(write("/elsewhere/public/_headers", "anything"));
    expectAllowed(write("../public/_headers", "anything"));
    expectAllowed(guard("fs_write", { text: "no path at all" }));
  });
});

describe("guardedKind", () => {
  it("covers exactly the sandbox files", () => {
    expect(guardedKind("public/_headers")).toBe("headers");
    expect(guardedKind("packages/frame/src/harness.ts")).toBe("frame");
    expect(guardedKind("packages/frame/package.json")).toBe("frame");
    expect(guardedKind("packages/page/src/run/frame-host.ts")).toBe("frame-host");
    expect(guardedKind("packages/page/src/run/frame-host-media.ts")).toBe("frame-host");
    expect(guardedKind("packages/shared/src/harness-protocol.ts")).toBe("harness-protocol");
    expect(guardedKind("packages/shared/src/creature-contract.ts")).toBe("limits");
    expect(guardedKind("tools/phase0/sandbox-runner.ts")).toBe("sandbox-runner");
    expect(guardedKind("packages/page/src/main.tsx")).toBeUndefined();
    expect(guardedKind("packages/frame/src/harness.test.ts")).toBeUndefined();
    expect(guardedKind("packages/frame/dist/frame.html")).toBeUndefined();
    expect(guardedKind("public/robots.txt")).toBeUndefined();
  });
});
