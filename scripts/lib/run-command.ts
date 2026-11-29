// Child-process runner for the command hooks' entry points (scripts/hooks/).
//
// `runCommand` starts a program with no shell (every argument reaches the
// program as one argv entry, whatever characters it holds), captures stdout
// and stderr interleaved in arrival order, and optionally enforces a
// deadline. With a deadline the child leads its own process group, so the
// deadline (or `abort`) stops the whole tree: `npm run x` starts a shell and
// a Node process below npm, and killing npm alone would leave the Node
// process running (for the seed-pairs hook, still making paid calls).
//
// `npmScriptCommand` builds the program and arguments for `npm run --silent
// <script> -- <args>`. Under `npm run`, `npm_execpath` is npm's own CLI;
// running it with this Node avoids depending on the hook shell's PATH.

import { spawn } from "node:child_process";

export interface CommandResult {
  /** Exit status; 1 when the child was ended by a signal or the deadline. */
  readonly status: number;
  /** stdout and stderr, interleaved in arrival order. */
  readonly output: string;
  /** True when the deadline (or `abort`) ended the child. */
  readonly timedOut: boolean;
}

export interface RunCommandOptions {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  /** Ends the child (SIGTERM to its group, then SIGKILL) after this long. */
  readonly timeoutMs?: number;
  /** Time between SIGTERM and SIGKILL. Default 5 s. */
  readonly killGraceMs?: number;
  /** Ends the child as the deadline would. */
  readonly signal?: AbortSignal;
}

export interface Command {
  readonly program: string;
  readonly args: readonly string[];
}

/** `npm run --silent <script> -- <args>`, run with this Node when npm's CLI path is known. */
export function npmScriptCommand(script: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): Command {
  const npmArgs = ["run", "--silent", script, "--", ...args];
  const npmCli = env.npm_execpath;
  return npmCli !== undefined && npmCli !== ""
    ? { program: process.execPath, args: [npmCli, ...npmArgs] }
    : { program: "npm", args: npmArgs };
}

export function runCommand(command: Command, options: RunCommandOptions): Promise<CommandResult> {
  const grouped = options.timeoutMs !== undefined || options.signal !== undefined;
  const child = spawn(command.program, [...command.args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: grouped && process.platform !== "win32",
  });
  const chunks: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));

  let timedOut = false;
  let exited = false;
  const timers: NodeJS.Timeout[] = [];
  const signalTree = (signal: NodeJS.Signals): void => {
    if (exited || child.pid === undefined) return;
    try {
      if (grouped && process.platform !== "win32") process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      // Already gone.
    }
  };
  const stop = (): void => {
    if (timedOut || exited) return;
    timedOut = true;
    signalTree("SIGTERM");
    timers.push(
      setTimeout(() => {
        signalTree("SIGKILL");
      }, options.killGraceMs ?? 5_000),
    );
  };
  if (options.timeoutMs !== undefined) timers.push(setTimeout(stop, options.timeoutMs));
  if (options.signal !== undefined) {
    if (options.signal.aborted) stop();
    else options.signal.addEventListener("abort", stop, { once: true });
  }

  return new Promise((settle, fail) => {
    child.on("error", (error) => {
      exited = true;
      for (const timer of timers) clearTimeout(timer);
      fail(error);
    });
    child.on("close", (code, signal) => {
      exited = true;
      for (const timer of timers) clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
      let output = Buffer.concat(chunks).toString("utf8");
      if (signal !== null) output = `${output}\n(stopped by ${signal})`;
      settle({ status: code ?? 1, output, timedOut });
    });
  });
}
