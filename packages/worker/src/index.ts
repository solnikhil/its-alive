// Worker entry point (task 10.4). `/api/*` goes to the router (routes.ts);
// every other path is a static asset. With `run_worker_first = ["/api/*"]`
// in wrangler.toml the assets service answers non-API paths before the
// Worker runs, and any that still reach the Worker are forwarded to the
// ASSETS binding, which applies `_headers` (R15.3).

import { Budget, Db } from "./db.ts";
import type { WorkerEnv } from "./env.ts";
import { createApiRouter, isApiPath } from "./router.ts";
import { ROUTES } from "./routes.ts";
import { sweepAbandonedRuns } from "./sweep.ts";

const handleApi = createApiRouter(ROUTES);

export default {
  fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (isApiPath(pathname)) return handleApi(request, env, ctx);
    return env.ASSETS.fetch(request);
  },

  scheduled(controller, env, ctx): void {
    // Each scheduled invocation has its own platform budget, like a request.
    const db = new Db(env.DB, new Budget());
    ctx.waitUntil(sweepAbandonedRuns(db, controller.scheduledTime));
  },
} satisfies ExportedHandler<WorkerEnv>;
