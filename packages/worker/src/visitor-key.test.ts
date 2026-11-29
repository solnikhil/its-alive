import { describe, expect, it } from "vitest";
import { CLIENT_IP_HEADER, MissingClientIp, MissingSecret, clientIp, visitorKey, visitorKeyFor } from "./visitor-key.ts";

describe("visitorKey (R28.6, OD-9)", () => {
  it("is HMAC-SHA256 with IP_SALT as the key and the IP as the message (RFC 4231 test case 2)", async () => {
    // RFC 4231 §4.3: key "Jefe", data "what do ya want for nothing?".
    expect(await visitorKey("what do ya want for nothing?", "Jefe")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });

  it("is 64 lowercase hex characters that do not contain the IP", async () => {
    for (const ip of ["203.0.113.7", "2001:db8::1", "198.51.100.255"]) {
      const key = await visitorKey(ip, "test-only-salt");
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      expect(key).not.toContain(ip);
    }
  });

  it("is stable for one IP and salt, and differs when either changes", async () => {
    const a = await visitorKey("203.0.113.7", "salt-one");
    expect(await visitorKey("203.0.113.7", "salt-one")).toBe(a);
    expect(await visitorKey("203.0.113.8", "salt-one")).not.toBe(a);
    expect(await visitorKey("203.0.113.7", "salt-two")).not.toBe(a);
  });

  it("refuses to run without IP_SALT, naming the binding only", async () => {
    await expect(visitorKey("203.0.113.7", undefined)).rejects.toThrow(MissingSecret);
    await expect(visitorKey("203.0.113.7", "")).rejects.toThrow("the IP_SALT secret is not set");
  });
});

describe("clientIp", () => {
  it(`reads the ${CLIENT_IP_HEADER} header Cloudflare sets`, () => {
    const request = new Request("https://lab.test/api/run", { headers: { [CLIENT_IP_HEADER]: " 203.0.113.7 " } });
    expect(clientIp(request)).toBe("203.0.113.7");
  });

  it("throws MissingClientIp when the header is absent or blank, and ignores X-Forwarded-For", () => {
    expect(() => clientIp(new Request("https://lab.test/"))).toThrow(MissingClientIp);
    expect(() => clientIp(new Request("https://lab.test/", { headers: { [CLIENT_IP_HEADER]: "  " } }))).toThrow(MissingClientIp);
    expect(() => clientIp(new Request("https://lab.test/", { headers: { "X-Forwarded-For": "203.0.113.7" } }))).toThrow(MissingClientIp);
  });

  it("visitorKeyFor hashes the request's client IP", async () => {
    const request = new Request("https://lab.test/", { headers: { [CLIENT_IP_HEADER]: "203.0.113.7" } });
    expect(await visitorKeyFor(request, "salt-one")).toBe(await visitorKey("203.0.113.7", "salt-one"));
  });
});
