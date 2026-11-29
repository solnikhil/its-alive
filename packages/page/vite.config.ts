import { readFileSync } from "node:fs";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const repoRoot = join(import.meta.dirname, "../..");

// The built Locked_Frame document (scripts/build-frame.ts, run by the frame
// workspace's build before this one) is copied byte-for-byte into the
// assets as frame.html, which Cloudflare serves on /frame. The CSP check
// after the build compares it with the hashes in _headers (R15.4, R15.5).
const FRAME_DOCUMENT = join(repoRoot, "packages/frame/dist/frame.html");

function lockedFrame(): Plugin {
  return {
    name: "its-alive-locked-frame",
    apply: "build",
    generateBundle() {
      let source: Buffer;
      try {
        source = readFileSync(FRAME_DOCUMENT);
      } catch (error: unknown) {
        throw new Error(
          `the Locked_Frame document ${FRAME_DOCUMENT} is missing; run \`npm run build\` from the repository root (the frame workspace builds it first)`,
          { cause: error },
        );
      }
      this.emitFile({ type: "asset", fileName: "frame.html", source: new Uint8Array(source) });
    },
  };
}

export default defineConfig({
  plugins: [react(), lockedFrame()],
  // The repository's public/ holds _headers (the Frame_Policy and the app
  // CSP); Vite copies it unchanged into dist/, the static assets directory
  // wrangler.toml serves, where Cloudflare applies it (R15.3).
  publicDir: join(repoRoot, "public"),
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // No source maps in the shipped bundle; check:secrets scans dist/.
    sourcemap: false,
  },
});
