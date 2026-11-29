// Builds the Locked_Frame document (task 13.1, R15.1, R15.4).
//
// The document is packages/frame/src/frame-document.ts's template around:
//   - one inline script: packages/frame/src/frame-entry.ts bundled by Vite
//     into one IIFE, not minified, with __ITS_ALIVE_HARNESS_SOURCE__ replaced
//     by the HARNESS_SOURCE string Node builds from harness.ts (the string
//     the Harness tests evaluate and the Phase 0 runner uses);
//   - one inline stylesheet: packages/frame/src/frame.css as written.
//
// Same sources, same Node and same locked Vite give the same bytes, so the
// SHA-256 hashes in public/_headers stay valid until a source changes. When
// one does, `npm run csp:update` rebuilds and rewrites the two hashes, and
// the build's CSP check fails until it has.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "vite";
import { HARNESS_SOURCE } from "../../packages/frame/src/harness.ts";
import { renderFrameDocument, readFrameDocument } from "../../packages/frame/src/frame-document.ts";
import { cspSha256 } from "../../packages/frame/src/frame-policy.ts";

export const REPO_ROOT = join(import.meta.dirname, "../..");
export const FRAME_PACKAGE_DIR = join(REPO_ROOT, "packages/frame");
/** Where the frame build writes the document; the Page build copies it into its assets as frame.html. */
export const FRAME_DIST_FILE = join(FRAME_PACKAGE_DIR, "dist/frame.html");
const ENTRY = join(FRAME_PACKAGE_DIR, "src/frame-entry.ts");
const STYLESHEET = join(FRAME_PACKAGE_DIR, "src/frame.css");

/** The build-time constant the entry declares. */
export const HARNESS_SOURCE_CONSTANT = "__ITS_ALIVE_HARNESS_SOURCE__";

export interface BuiltFrame {
  readonly html: string;
  readonly script: string;
  readonly style: string;
  readonly scriptHash: string;
  readonly styleHash: string;
}

/** Bundles the frame runtime into the inline script's text. */
export async function bundleFrameScript(harnessSource: string = HARNESS_SOURCE): Promise<string> {
  const result = await build({
    configFile: false,
    root: FRAME_PACKAGE_DIR,
    logLevel: "silent",
    publicDir: false,
    define: { [HARNESS_SOURCE_CONSTANT]: JSON.stringify(harnessSource) },
    build: {
      write: false,
      minify: false,
      target: "es2023",
      copyPublicDir: false,
      modulePreload: false,
      reportCompressedSize: false,
      lib: { entry: ENTRY, formats: ["iife"], name: "ItsAliveLockedFrame", fileName: () => "frame.js" },
      // Module ids (and the `// <module id>` comments the bundle carries) are
      // relative to this directory, so the bytes do not depend on where the
      // build is started from (the repo root or the frame workspace).
      rolldownOptions: { cwd: REPO_ROOT },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const chunks = outputs.flatMap((output) => ("output" in output ? output.output : [])).filter((item) => item.type === "chunk");
  if (chunks.length !== 1 || chunks[0] === undefined) {
    throw new Error(`the frame bundle must be one chunk, Vite produced ${chunks.length}`);
  }
  const code = chunks[0].code;
  if (code.includes(HARNESS_SOURCE_CONSTANT)) throw new Error(`${HARNESS_SOURCE_CONSTANT} was not replaced in the frame bundle`);
  if (!code.includes(JSON.stringify(harnessSource))) throw new Error("the frame bundle does not carry the Harness source");
  return code;
}

/** Builds the whole document and its two hashes; checks the document reads back to the same parts. */
export async function buildFrame(): Promise<BuiltFrame> {
  const script = await bundleFrameScript();
  const style = await readFile(STYLESHEET, "utf8");
  const html = renderFrameDocument({ script, style });
  const parts = readFrameDocument(html);
  if (parts.script !== script || parts.style !== style) throw new Error("the frame document does not read back to its own script and stylesheet");
  return { html, script, style, scriptHash: await cspSha256(script), styleHash: await cspSha256(style) };
}
