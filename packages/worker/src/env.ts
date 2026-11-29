// The Worker's bindings, as declared in the root wrangler.toml (task 10.1).
// Keep this interface and that file in step: scripts/wrangler-config.test.ts
// checks the binding names.

export interface WorkerEnv {
  /** The one D1 database (`[[d1_databases]]`, database_name "its-alive"). Schema: migrations/. */
  readonly DB: D1Database;
  /** Static assets: the built Page and Locked_Frame (`[assets]`). */
  readonly ASSETS: Fetcher;
  /** OpenRouter model id from Server configuration (`[vars]`, R29.3). Empty means none is configured. */
  readonly MODEL_ID: string;
  /**
   * Runtime secret (R29.1). Absent until the user runs `wrangler secret put`.
   * Never log it, return it or put it in an error.
   */
  readonly OPENROUTER_API_KEY?: string;
  /** Runtime secret: the salt of Visitor_Key = HMAC-SHA256(IP, IP_SALT) (R28.6, OD-9). */
  readonly IP_SALT?: string;
}
