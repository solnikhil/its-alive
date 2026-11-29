// An ASSETS binding for the Node `worker` Vitest project, over a real
// static-assets directory (the built packages/page/dist), with the
// documented behaviour of Cloudflare's assets service for the settings in
// wrangler.toml:
//
// - `html_handling = "auto-trailing-slash"` (the default): `/frame` serves
//   `frame.html`, `/frame.html` answers 307 to `/frame`, `/` serves
//   `index.html`, a folder `/x/` serves `x/index.html`, and the other
//   non-canonical forms redirect to the canonical one
//   (developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/);
// - `not_found_handling = "single-page-application"`: a path with no asset
//   gets `index.html` with 200;
// - `_headers` in the directory is not served; its rules are applied to
//   the platform's ETag, Content-Type and Cache-Control by
//   scripts/lib/headers-file.ts (the same rules engine the build-time CSP
//   check uses);
// - only GET and HEAD are served (405 otherwise);
// - the _headers rules apply to every response it gives, redirects and
//   405s included, as Cloudflare's asset-worker attaches them.
//
// The agent sandbox cannot start workerd, so this is how the smoke test
// (smoke.test.ts) sends the smoke script's requests through the real Worker
// fetch handler and the real built assets. The real assets service is
// exercised by `npm run worker:dev` + `npm run smoke` (docs/handoff.md).

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { applyHeaderRules, parseHeadersFile, type HeaderList } from "../../../scripts/lib/headers-file.ts";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/** Files the assets service reads as configuration and never serves. */
const CONFIG_FILES = new Set(["/_headers", "/_redirects", "/.assetsignore"]);

export interface NodeAssets extends Fetcher {
  /** Every request the binding answered, in order: `${method} ${pathname}`. */
  readonly requests: readonly string[];
}

export function nodeAssets(directory: string): NodeAssets {
  const headersPath = join(directory, "_headers");
  const rules = existsSync(headersPath) ? parseHeadersFile(readFileSync(headersPath, "utf8")).rules : [];
  const requests: string[] = [];

  const file = (pathname: string): string | undefined => {
    if (CONFIG_FILES.has(pathname)) return undefined;
    const full = normalize(join(directory, decodeURIComponent(pathname)));
    if (!full.startsWith(directory + sep) && full !== directory) return undefined;
    return existsSync(full) && statSync(full).isFile() ? full : undefined;
  };

  interface Plain {
    readonly status: number;
    readonly body: Uint8Array | null;
    readonly headers: HeaderList;
  }

  const redirect = (location: string): Plain => ({ status: 307, body: null, headers: [["Location", location]] });

  const asset = (full: string): Plain => {
    const bytes = new Uint8Array(readFileSync(full));
    return {
      status: 200,
      body: bytes,
      headers: [
        ["ETag", `"${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}"`],
        ["Content-Type", CONTENT_TYPES[extname(full).toLowerCase()] ?? "application/octet-stream"],
        ["Cache-Control", "public, max-age=0, must-revalidate"],
      ],
    };
  };

  /** What the assets service answers before _headers is applied. */
  const resolve = (method: string, pathname: string): Plain => {
    if (method !== "GET" && method !== "HEAD") return { status: 405, body: null, headers: [] };

    // auto-trailing-slash
    if (pathname.endsWith("/index.html") || pathname.endsWith("/index")) {
      const folder = pathname.slice(0, pathname.lastIndexOf("/") + 1);
      if (file(`${folder}index.html`) !== undefined) return redirect(folder);
    }
    if (pathname.endsWith(".html")) {
      const bare = pathname.slice(0, -".html".length);
      if (file(pathname) !== undefined) return redirect(bare);
      if (file(`${bare}/index.html`) !== undefined) return redirect(`${bare}/`);
    }
    if (pathname.endsWith("/")) {
      const index = file(`${pathname}index.html`);
      if (index !== undefined) return asset(index);
      if (pathname !== "/" && file(`${pathname.slice(0, -1)}.html`) !== undefined) return redirect(pathname.slice(0, -1));
    } else {
      const exact = pathname.endsWith(".html") ? undefined : file(pathname);
      if (exact !== undefined) return asset(exact);
      const html = file(`${pathname}.html`);
      if (html !== undefined) return asset(html);
      if (file(`${pathname}/index.html`) !== undefined) return redirect(`${pathname}/`);
    }

    // single-page-application
    const index = file("/index.html");
    return index === undefined ? { status: 404, body: null, headers: [] } : asset(index);
  };

  const answer = (request: Request): Response => {
    const url = new URL(request.url);
    requests.push(`${request.method} ${url.pathname}`);
    const plain = resolve(request.method, url.pathname);
    // _headers applies to every response of the assets service, redirects included.
    const headers = new Headers();
    for (const [name, value] of applyHeaderRules(rules, { host: url.hostname, pathname: url.pathname }, plain.headers)) headers.append(name, value);
    return new Response(request.method === "HEAD" ? null : plain.body, { status: plain.status, headers });
  };

  const binding = {
    requests,
    fetch: (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => Promise.resolve(answer(new Request(input, init))),
    connect: (): never => {
      throw new Error("the assets binding has no connect()");
    },
  };
  return binding;
}
