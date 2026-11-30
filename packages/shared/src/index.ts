// Public entry point of @its-alive/shared. Every module that runs in more
// than one runtime is re-exported here.
//
// parse-check.ts is deliberately NOT re-exported: it depends on acorn, and
// the Worker imports this root entry. The Page imports it from the
// `@its-alive/shared/parse-check` subpath instead, so acorn stays out of the
// Worker bundle. harness-protocol.ts is published on its own subpath for the
// two Harness hosts (the frame and the Phase 0 sandbox).
//
// verdict.ts is re-exported (task 6.10): it imports only block-checker,
// creature-contract and types, all already in this graph, so it adds no
// platform API or dependency to the Worker. scripts/shared-entry.test.ts
// guards the graph.
export * from "./api-errors.ts";
export * from "./block-checker.ts";
export * from "./bundle.ts";
export * from "./catalog/entries.ts";
export * from "./catalog/fossil-files.ts";
export * from "./catalog/validate.ts";
export * from "./catalog/worked-examples.ts";
export * from "./creature-contract.ts";
export * from "./markers.ts";
export * from "./openrouter.ts";
export * from "./openrouter-errors.ts";
export * from "./openrouter-sse.ts";
export * from "./pair-score.ts";
export * from "./sse-extract.ts";
export * from "./trim.ts";
export * from "./types.ts";
export * from "./upstream.ts";
export * from "./verdict.ts";
export * from "./web-platform.ts";
