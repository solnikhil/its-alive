import { describe, expect, it } from "vitest";
import { npmScriptCommand, runCommand } from "./run-command.ts";

const node = (source: string): { program: string; args: string[] } => ({ program: process.execPath, args: ["-e", source] });

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("runCommand", () => {
  it("returns the exit status and stdout and stderr together", async () => {
    const result = await runCommand(node("process.stdout.write('out '); process.stderr.write('err'); process.exitCode = 3;"), { cwd: process.cwd() });
    expect(result).toEqual({ status: 3, output: "out err", timedOut: false });
  });

  it("passes each argument whole, with no shell", async () => {
    const result = await runCommand(
      { program: process.execPath, args: ["-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", "a b", "$HOME;x"] },
      { cwd: process.cwd() },
    );
    expect(JSON.parse(result.output)).toEqual(["a b", "$HOME;x"]);
  });

  it("stops the whole process tree at the deadline", async () => {
    // The child starts a grandchild that would sleep for a minute, prints its
    // pid, then sleeps itself. The deadline must end both.
    const source = [
      "const { spawn } = require('node:child_process');",
      "const g = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });",
      "process.stdout.write(String(g.pid) + '\\n');",
      "setTimeout(() => {}, 60000);",
    ].join("\n");
    const result = await runCommand(node(source), { cwd: process.cwd(), timeoutMs: 500, killGraceMs: 500 });
    expect(result.timedOut).toBe(true);
    expect(result.status).toBe(1);
    const grandchild = Number(result.output.split("\n")[0]);
    expect(Number.isInteger(grandchild) && grandchild > 0).toBe(true);
    await new Promise((settle) => setTimeout(settle, 200));
    expect(isAlive(grandchild)).toBe(false);
  }, 10_000);

  it("stops the child when the signal aborts", async () => {
    const controller = new AbortController();
    const running = runCommand(node("setTimeout(() => {}, 60000)"), { cwd: process.cwd(), signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 100);
    expect((await running).timedOut).toBe(true);
  }, 10_000);
});

describe("npmScriptCommand", () => {
  it("runs npm's CLI with this Node when npm_execpath is known, else npm from PATH", () => {
    expect(npmScriptCommand("phase0", ["--model", "a b"], { npm_execpath: "/npm/cli.js" })).toEqual({
      program: process.execPath,
      args: ["/npm/cli.js", "run", "--silent", "phase0", "--", "--model", "a b"],
    });
    expect(npmScriptCommand("phase0", [], {})).toEqual({ program: "npm", args: ["run", "--silent", "phase0", "--"] });
  });
});
