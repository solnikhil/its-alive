// The frame build (`npm run build --workspace @its-alive/frame`, task 13.1):
// writes the Locked_Frame document to packages/frame/dist/frame.html, which
// the Page build copies byte-for-byte into packages/page/dist/frame.html,
// the asset served on /frame. See scripts/lib/frame-build.ts.
//
// Usage: node scripts/build-frame.ts [--out <file>]

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { FRAME_DIST_FILE, buildFrame } from "./lib/frame-build.ts";

async function main(argv: readonly string[]): Promise<number> {
  const outIndex = argv.indexOf("--out");
  const outArg = outIndex >= 0 ? argv[outIndex + 1] : undefined;
  if (outIndex >= 0 && (outArg === undefined || outArg.startsWith("--"))) {
    console.error("build-frame: --out needs a file path");
    return 2;
  }
  const out = outArg === undefined ? FRAME_DIST_FILE : resolve(outArg);
  const frame = await buildFrame();
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, frame.html, "utf8");
  console.log(`build-frame: wrote ${relative(process.cwd(), out) || out} (${Buffer.byteLength(frame.html)} bytes)`);
  console.log(`  script-src ${frame.scriptHash}`);
  console.log(`  style-src  ${frame.styleHash}`);
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
