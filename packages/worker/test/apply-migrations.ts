// Setup file of the `worker-runtime` Vitest project (task 10.5): applies
// every migration in migrations/ to the local D1 binding before each test
// file, the same files `wrangler d1 migrations apply` applies. Migrations
// already applied are skipped, so this is safe to run per file.

import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
