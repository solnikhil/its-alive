// The smoke checks' verdicts (tools/lib/smoke.ts, task 14.1) on deployments
// that are right and on each way one can be wrong. The happy path through
// the real Worker and the real built assets is
// packages/worker/test/smoke.test.ts; here a small in-memory site answers, so
// each failure can be produced on purpose.

import { describe, expect, it } from "vitest";
import { renderFrameDocument } from "@its-alive/frame/document";
import { cspSha256, framePolicyFor } from "@its-alive/frame/policy";
import { MAX_BUNDLE_FILES, SmokeUsageError, UNKNOWN_ENTRY_ID, assetPaths, normaliseBaseUrl, runSmoke, type SmokeFetch } from "./smoke.ts";

const SCRIPT = 'parent.postMessage("ready", "*");\n';
const STYLE = "body { margin: 0 }\n";
const FRAME = renderFrameDocument({ script: SCRIPT, style: STYLE });
const POLICY = framePolicyFor(await cspSha256(SCRIPT), await cspSha256(STYLE));
const PAGE = '<!doctype html><script type="module" crossorigin src="/assets/index-abc.js"></script><link rel="stylesheet" href="/assets/index-abc.css">';
const PAGE_HEADERS = { "content-type": "text/html", "content-security-policy": "default-src 'none'", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Site = Record<string, (init: RequestInit | undefined) => Response>;

function site(overrides: Site = {}): { fetch: SmokeFetch; requests: string[] } {
  const routes: Site = {
    "/frame": () => new Response(FRAME, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": POLICY } }),
    "/": () => new Response(PAGE, { headers: PAGE_HEADERS }),
    "/api/run": (init) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { a: string };
      return json(400, { error: { code: "unknown-id", message: "No such Catalog entry.", field: "a", id: body.a } });
    },
    "/api/gallery": () => json(501, { error: { code: "not-implemented", message: "Not built yet." } }),
    "/api/graveyard": () => json(200, { items: [] }),
    "/assets/index-abc.js": () => new Response('import("./chunk-1.js"); const s = "notafile.js";', { headers: { "content-type": "text/javascript" } }),
    "/assets/chunk-1.js": () => new Response("export const x = 1;", { headers: { "content-type": "text/javascript" } }),
    "/assets/index-abc.css": () => new Response("body{}", { headers: { "content-type": "text/css" } }),
    ...overrides,
  };
  const requests: string[] = [];
  return {
    requests,
    fetch: (input, init) => {
      const path = input.replace("https://lab.test", "");
      requests.push(`${init?.method ?? "GET"} ${path}`);
      const route = routes[path];
      // Like the single-page-app fallback: an unknown path gets the Page.
      return Promise.resolve(route === undefined ? new Response(PAGE, { headers: PAGE_HEADERS }) : route(init));
    },
  };
}

async function verdicts(fetch: SmokeFetch): Promise<Record<string, string>> {
  const checks = await runSmoke("https://lab.test/", fetch);
  return Object.fromEntries(checks.map((check) => [check.name, `${check.ok ? "ok" : "FAIL"}: ${check.detail}`]));
}

describe("runSmoke", () => {
  it("passes a correct deployment, and says what each check saw", async () => {
    const { fetch, requests } = site();
    expect(await verdicts(fetch)).toEqual({
      "frame-policy": "ok: Content-Security-Policy is R15.3 verbatim with the served document's hashes",
      "page-headers": "ok: app CSP, COOP same-origin and COEP require-corp",
      "run-unknown-id": `ok: 400 unknown-id naming ${UNKNOWN_ENTRY_ID} (field a)`,
      gallery: "ok: 501 not-implemented (built in a later task)",
      graveyard: "ok: 200 JSON",
      "bundle-secrets": "ok: 5 file(s) scanned (2 script(s)); no OpenRouter key",
    });
    expect(requests).toContain("POST /api/run");
    expect(requests).toContain("GET /assets/notafile.js");
  });

  it("fails when the frame's header is missing, loosened or for another document", async () => {
    const missing = site({ "/frame": () => new Response(FRAME, { headers: { "content-type": "text/html" } }) });
    expect((await verdicts(missing.fetch))["frame-policy"]).toBe(`FAIL: GET /frame has no Content-Security-Policy header; expected: ${POLICY}`);

    const loose = site({ "/frame": () => new Response(FRAME, { headers: { "content-type": "text/html", "content-security-policy": POLICY.replace("connect-src 'none'", "connect-src *") } }) });
    const detail = (await verdicts(loose.fetch))["frame-policy"] ?? "";
    expect(detail).toContain("FAIL: GET /frame Content-Security-Policy is not the Frame_Policy for the served document.");
    expect(detail).toContain(`extra token * in "connect-src"`);

    const stale = site({ "/frame": () => new Response(FRAME.replace("margin: 0", "margin: 1px"), { headers: { "content-type": "text/html", "content-security-policy": POLICY } }) });
    expect((await verdicts(stale.fetch))["frame-policy"]).toMatch(/expected: .*\n {4}actual: {3}sandbox allow-scripts/);

    const joined = site({ "/frame": () => new Response(FRAME, { headers: [["content-type", "text/html"], ["content-security-policy", "default-src 'none'"], ["content-security-policy", POLICY]] }) });
    expect((await verdicts(joined.fetch))["frame-policy"]).toContain("actual:   default-src 'none', sandbox allow-scripts;");
  });

  it("fails when /frame is redirected or is not the Locked_Frame document", async () => {
    const redirected = site({ "/frame": () => new Response(null, { status: 307, headers: { location: "/" } }) });
    expect((await verdicts(redirected.fetch))["frame-policy"]).toBe("FAIL: GET /frame answered 307 (Location: /), expected 200");
    const spa = site({ "/frame": () => new Response(PAGE, { headers: { ...PAGE_HEADERS, "content-security-policy": POLICY } }) });
    expect((await verdicts(spa.fetch))["frame-policy"]).toMatch(/^FAIL: GET \/frame is not the Locked_Frame document: /);
  });

  it("fails when the Page lacks its headers", async () => {
    const bare = site({ "/": () => new Response(PAGE, { headers: { "content-type": "text/html", "content-security-policy": "default-src 'none'" } }) });
    expect((await verdicts(bare.fetch))["page-headers"]).toBe('FAIL: GET / Cross-Origin-Opener-Policy is null, expected "same-origin"');
    const framed = site({ "/": () => new Response(PAGE, { headers: { ...PAGE_HEADERS, "content-security-policy": POLICY } }) });
    expect((await verdicts(framed.fetch))["page-headers"]).toMatch(/^FAIL: GET \/ carries the Frame_Policy instead of the app CSP/);
  });

  it("fails when /api/run does not name the unknown id", async () => {
    const wrong = site({ "/api/run": () => json(400, { error: { code: "unknown-id", field: "a", id: "something-else" } }) });
    expect((await verdicts(wrong.fetch))["run-unknown-id"]).toBe(`FAIL: POST /api/run's error does not name the unknown id: {"code":"unknown-id","field":"a","id":"something-else"}`);
    const broken = site({ "/api/run": () => json(500, { error: { code: "internal-error" } }) });
    expect((await verdicts(broken.fetch))["run-unknown-id"]).toMatch(/^FAIL: POST \/api\/run with an unknown id answered 500/);
    const html = site({ "/api/run": () => new Response(PAGE, { status: 200, headers: PAGE_HEADERS }) });
    expect((await verdicts(html.fetch))["run-unknown-id"]).toBe('FAIL: POST /api/run answered 200 with content-type "text/html", expected JSON');
  });

  it("fails when the gallery or graveyard answers anything else", async () => {
    const down = site({ "/api/gallery": () => json(500, { error: { code: "internal-error" } }) });
    expect((await verdicts(down.fetch)).gallery).toBe('FAIL: GET /api/gallery answered 500 {"error":{"code":"internal-error"}}');
  });

  it("fails when the served bundle holds an OpenRouter key", async () => {
    const key = ["sk", "or", "v1", "0123456789abcdef0123456789abcdef"].join("-");
    const leaky = site({ "/assets/chunk-1.js": () => new Response(`const k = "${key}";`, { headers: { "content-type": "text/javascript" } }) });
    const detail = (await verdicts(leaky.fetch))["bundle-secrets"] ?? "";
    expect(detail).toMatch(/^FAIL: OpenRouter key pattern in the served bundle: \/assets\/chunk-1\.js:1:12 sk-or-… \(\d+ chars\)$/);
    expect(detail).not.toContain(key);
  });

  it("fails when the Page's own bundle files are missing or there is no script", async () => {
    const missing = site({ "/assets/index-abc.css": () => new Response("no", { status: 404, headers: { "content-type": "text/plain" } }) });
    expect((await verdicts(missing.fetch))["bundle-secrets"]).toBe("FAIL: GET /assets/index-abc.css (referenced by the Page) answered 404 text/plain");
    const noScript = site({ "/": () => new Response("<!doctype html><p>hi</p>", { headers: PAGE_HEADERS }) });
    expect((await verdicts(noScript.fetch))["bundle-secrets"]).toBe("FAIL: the Page references no same-origin script, so there is no bundle to scan");
  });

  it("stops crawling past the bundle file limit", async () => {
    const many = Array.from({ length: MAX_BUNDLE_FILES + 5 }, (_, index) => `"/assets/c${index}.js"`).join(",");
    const crawl = site({ "/assets/index-abc.js": () => new Response(`[${many}]`, { headers: { "content-type": "text/javascript" } }) });
    const original = crawl.fetch;
    const fetch: SmokeFetch = (input, init) =>
      /\/assets\/c\d+\.js$/.test(input) ? Promise.resolve(new Response("1", { headers: { "content-type": "text/javascript" } })) : original(input, init);
    expect((await verdicts(fetch))["bundle-secrets"]).toBe(`FAIL: more than ${MAX_BUNDLE_FILES} bundle files referenced; refusing to crawl further`);
  });

  it("reports a network error as that check's failure, not a crash", async () => {
    const offline: SmokeFetch = () => Promise.reject(new TypeError("fetch failed"));
    const result = await verdicts(offline);
    expect(Object.values(result).every((detail) => detail.startsWith("FAIL: "))).toBe(true);
    expect(result["frame-policy"]).toBe("FAIL: fetch failed");
  });
});

describe("normaliseBaseUrl", () => {
  it("accepts an origin, with or without a trailing slash", () => {
    expect(normaliseBaseUrl("https://its-alive.example.com/")).toBe("https://its-alive.example.com");
    expect(normaliseBaseUrl(" HTTP://localhost:8787 ")).toBe("http://localhost:8787");
  });

  it("refuses anything with a path, query or another scheme", () => {
    for (const bad of ["https://x.test/app", "https://x.test?x=1", "ftp://x.test", "x.test", ""]) {
      expect(() => normaliseBaseUrl(bad)).toThrow(SmokeUsageError);
    }
  });
});

describe("assetPaths", () => {
  it("finds same-origin scripts and stylesheets in HTML, and chunks in JS relative to the file", () => {
    expect(assetPaths('<script src="/assets/a.js"></script><link href="./b.css"><script src="https://cdn.test/x.js"></script><a href="/about">', "/")).toEqual(["/assets/a.js", "/b.css"]);
    expect(assetPaths('import("./c.js"); f("/assets/d.css"); x = "https://cdn.test/e.js"; y = "../up.js"', "/assets/a.js")).toEqual(["/assets/c.js", "/assets/d.css"]);
  });
});
