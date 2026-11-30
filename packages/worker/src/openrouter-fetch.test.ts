// The OpenRouter client's path to the platform fetch (task 18.1).

import { OPENROUTER_CHAT_COMPLETIONS_URL } from "@its-alive/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertOpenRouterUrl, OpenRouterUrlRefused, platformOpenRouterFetch } from "./openrouter-fetch.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("assertOpenRouterUrl", () => {
  it("passes only the fixed chat-completions endpoint", () => {
    expect(assertOpenRouterUrl(OPENROUTER_CHAT_COMPLETIONS_URL)).toBe("https://openrouter.ai/api/v1/chat/completions");
    for (const url of [
      "https://openrouter.ai/api/v1/chat/completions/",
      "https://openrouter.ai/api/v1/completions",
      "http://openrouter.ai/api/v1/chat/completions",
      "https://openrouter.ai.evil.test/api/v1/chat/completions",
      "https://OPENROUTER.ai/api/v1/chat/completions",
      "",
    ]) {
      expect(() => assertOpenRouterUrl(url), url).toThrow(OpenRouterUrlRefused);
    }
    expect(() => assertOpenRouterUrl(new Request(OPENROUTER_CHAT_COMPLETIONS_URL))).toThrow(OpenRouterUrlRefused);
  });
});

describe("platformOpenRouterFetch", () => {
  it("sends the request to the fixed endpoint without following redirects", async () => {
    const platform = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response(null, { status: 302, headers: { Location: "https://evil.test/" } })),
    );
    vi.stubGlobal("fetch", platform);
    const response = await platformOpenRouterFetch(OPENROUTER_CHAT_COMPLETIONS_URL, { method: "POST", body: "{}", redirect: "follow" });
    expect(response.status).toBe(302);
    expect(platform).toHaveBeenCalledTimes(1);
    expect(platform.mock.calls[0]?.[0]).toBe(OPENROUTER_CHAT_COMPLETIONS_URL);
    expect(platform.mock.calls[0]?.[1]).toMatchObject({ method: "POST", body: "{}", redirect: "manual" });
  });

  it("never reaches the platform for any other URL", () => {
    const platform = vi.fn(() => Promise.resolve(new Response("")));
    vi.stubGlobal("fetch", platform);
    expect(() => platformOpenRouterFetch("https://evil.test/", {})).toThrow(OpenRouterUrlRefused);
    expect(platform).not.toHaveBeenCalled();
  });
});
