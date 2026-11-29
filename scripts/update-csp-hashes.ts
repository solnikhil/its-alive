// csp:update (task 13.1, R15.4): rewrites the two Frame_Policy hashes in
// public/_headers to the SHA-256 of the built Locked_Frame's inline script
// and inline stylesheet. `npm run csp:update` builds the frame first, so the
// hashes are of the document the build ships.
//
// Only the hashes change. If the /frame rule's policy is not R15.3 with
// hashes (or the 'sha256-HASH' placeholders), the update is refused: a
// loosened or broken Frame_Policy is fixed by a person, never by this script.
//
// Usage: node scripts/update-csp-hashes.ts

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readFrameDocument } from "../packages/frame/src/frame-document.ts";
import { cspSha256 } from "../packages/frame/src/frame-policy.ts";
import { CspUpdateRefused, withFrameHashes } from "./lib/frame-delivery.ts";
import { FRAME_DIST_FILE } from "./lib/frame-build.ts";

const headersPath = join(import.meta.dirname, "../public/_headers");

try {
  const parts = readFrameDocument(readFileSync(FRAME_DIST_FILE, "utf8"));
  const hashes = { script: await cspSha256(parts.script), style: await cspSha256(parts.style) };
  const before = readFileSync(headersPath, "utf8");
  const after = withFrameHashes(before, hashes);
  if (after === before) {
    console.log(`csp:update: public/_headers already has script-src '${hashes.script}' and style-src '${hashes.style}'`);
  } else {
    writeFileSync(headersPath, after, "utf8");
    console.log(`csp:update: public/_headers now has script-src '${hashes.script}' and style-src '${hashes.style}'`);
  }
} catch (error: unknown) {
  if (!(error instanceof CspUpdateRefused)) throw error;
  console.error(`csp:update: refused. ${error.message}`);
  process.exitCode = 1;
}
