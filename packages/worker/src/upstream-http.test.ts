// Upstream request plumbing (R4.1, R10.2, R10.5, R10.7, R12.2): request
// options, the deadline, the capped body reader and real error text.

import { UPSTREAM_USER_AGENT } from "@its-alive/shared";
import { describe, expect, it } from "vitest";
import { hangForever, streamedBody } from "../test/upstream-spy.ts";
import { capErrorText, Deadline, describeFetchError, ERROR_TEXT_MAX_CHARS, formatSeconds, httpStatusText, isRedirect, readCappedBody, upstreamInit } from "./upstream-http.ts";

describe("upstreamInit", () => {
  it("sends the polite User-Agent, refuses redirects and carries the deadline's signal", () => {
    const deadline = new Deadline(1000);
    const init = upstreamInit("application/json", deadline);
    expect(new Headers(init.headers).get("User-Agent")).toBe(UPSTREAM_USER_AGENT);
    expect(new Headers(init.headers).get("Accept")).toBe("application/json");
    expect(init.redirect).toBe("manual");
    expect(init.method).toBe("GET");
    expect(init.signal).toBe(deadline.signal);
  });
});

describe("Deadline", () => {
  it("ends a step that never settles, and aborts its signal", async () => {
    const deadline = new Deadline(20);
    await expect(deadline.race(hangForever())).rejects.toMatchObject({ name: "TimeoutError" });
    expect(deadline.signal.aborted).toBe(true);
  });

  it("passes through a step that settles in time", async () => {
    const deadline = new Deadline(1000);
    await expect(deadline.race(Promise.resolve(7))).resolves.toBe(7);
    await expect(deadline.race(Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });
});

describe("readCappedBody", () => {
  it("reads a body within the cap", async () => {
    const body = await readCappedBody(new Response("hello"), 5, new Deadline(1000));
    expect(body.ok && new TextDecoder().decode(body.bytes)).toBe("hello");
  });

  it("reads an empty body", async () => {
    const body = await readCappedBody(new Response(null), 5, new Deadline(1000));
    expect(body).toEqual({ ok: true, bytes: new Uint8Array(0) });
  });

  it("refuses a declared length over the cap without reading", async () => {
    let pulled = false;
    const stream = new ReadableStream({
      pull() {
        pulled = true;
      },
    });
    const body = await readCappedBody(new Response(stream, { headers: { "Content-Length": "6" } }), 5, new Deadline(1000));
    expect(body).toEqual({ ok: false, declaredBytes: 6 });
    expect(pulled).toBe(false);
  });

  it("refuses a streamed body once its running count passes the cap, and cancels the stream", async () => {
    let cancelled = false;
    let chunks = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks += 1;
        controller.enqueue(new Uint8Array(4));
      },
      cancel() {
        cancelled = true;
      },
    });
    const body = await readCappedBody(new Response(stream), 10, new Deadline(1000));
    expect(body).toEqual({ ok: false });
    expect(cancelled).toBe(true);
    expect(chunks).toBeLessThanOrEqual(4);
  });

  it("accepts a body of exactly the cap", async () => {
    const body = await readCappedBody(new Response(streamedBody(new Uint8Array(0), 100, 7)), 100, new Deadline(1000));
    expect(body.ok && body.bytes.byteLength).toBe(100);
  });

  it("times out a body that stops arriving", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1));
      },
    });
    await expect(readCappedBody(new Response(stream), 100, new Deadline(20))).rejects.toMatchObject({ name: "TimeoutError" });
  });
});

describe("error text", () => {
  it("reports the deadline as the time it allowed", () => {
    expect(describeFetchError(new DOMException("The operation timed out.", "TimeoutError"), 4000)).toBe("timed out after 4 s");
    expect(describeFetchError(new TypeError("fetch failed", { cause: new DOMException("x", "TimeoutError") }), 4000)).toBe("timed out after 4 s");
    expect(formatSeconds(250)).toBe("0.25 s");
  });

  it("joins the cause chain with system error codes", () => {
    const error = new TypeError("fetch failed", { cause: Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }) });
    expect(describeFetchError(error, 4000)).toBe("fetch failed: certificate has expired (CERT_HAS_EXPIRED)");
    expect(describeFetchError(Object.assign(new Error("connect ECONNREFUSED 1.2.3.4:443"), { code: "ECONNREFUSED" }), 4000)).toBe("connect ECONNREFUSED 1.2.3.4:443");
    expect(describeFetchError("plain text", 4000)).toBe("plain text");
    expect(describeFetchError(undefined, 4000)).toBe("unknown fetch error");
    expect(describeFetchError(42, 4000)).toBe("unknown error");
  });

  it("caps long error text", () => {
    const text = describeFetchError(new Error("x".repeat(2000)), 4000);
    expect(text).toHaveLength(ERROR_TEXT_MAX_CHARS);
    expect(text.endsWith("…")).toBe(true);
    expect(capErrorText("short")).toBe("short");
  });

  it("formats HTTP statuses with and without status text", () => {
    expect(httpStatusText(new Response(null, { status: 404, statusText: "Not Found" }))).toBe("HTTP 404 Not Found");
    expect(httpStatusText(new Response(null, { status: 418 }))).toBe("HTTP 418");
  });

  it("treats 3xx as redirects", () => {
    expect([299, 300, 301, 304, 308, 399, 400].map(isRedirect)).toEqual([false, true, true, true, true, true, false]);
  });
});
