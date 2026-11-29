// Visitor_Key (R28.6, OD-9; task 10.4): the only visitor identity the Server
// keeps. Visitor_Key = lowercase hex of HMAC-SHA256(key = IP_SALT, message =
// the visitor's IP address). The raw IP is read from the request, hashed and
// dropped; it is never stored, logged or returned. Web Crypto only, so the
// same code runs in the Workers runtime and in Node's unit tests.

/** The header Cloudflare sets to the connecting client's IP address. Browsers cannot set it. */
export const CLIENT_IP_HEADER = "CF-Connecting-IP";

/** The request carries no client IP header, so no Visitor_Key can be computed. */
export class MissingClientIp extends Error {
  override readonly name = "MissingClientIp";
  constructor() {
    super(`the request has no ${CLIENT_IP_HEADER} header`);
  }
}

/** A required runtime secret is unset. The message names the binding, never a value. */
export class MissingSecret extends Error {
  override readonly name = "MissingSecret";
  readonly binding: string;
  constructor(binding: string) {
    super(`the ${binding} secret is not set`);
    this.binding = binding;
  }
}

/** The client IP Cloudflare recorded for `request`. Throws `MissingClientIp` when absent. */
export function clientIp(request: Request): string {
  const ip = request.headers.get(CLIENT_IP_HEADER)?.trim() ?? "";
  if (ip === "") throw new MissingClientIp();
  return ip;
}

const encoder = new TextEncoder();

/** Lowercase hex of HMAC-SHA256(key = `salt`, message = `ip`): 64 characters. */
export async function visitorKey(ip: string, salt: string | undefined): Promise<string> {
  if (salt === undefined || salt === "") throw new MissingSecret("IP_SALT");
  const key = await crypto.subtle.importKey("raw", encoder.encode(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(ip)));
  let hex = "";
  for (const byte of mac) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/** The Visitor_Key of the client that sent `request`. */
export function visitorKeyFor(request: Request, salt: string | undefined): Promise<string> {
  return visitorKey(clientIp(request), salt);
}
