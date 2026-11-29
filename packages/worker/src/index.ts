// Worker entry point. The router and the /api/* handlers are added by the
// Phase 1 Worker skeleton tasks; until then every request gets a 404.
export default {
  fetch(): Response {
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler;
