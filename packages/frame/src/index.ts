// Entry point of @its-alive/frame. The frame document and Renderer are added
// by the Locked_Frame tasks; the Harness is also reachable as
// `@its-alive/frame/harness` for hosts that need only the Harness string.
export { HARNESS_SOURCE, buildHarnessSource } from "./harness.ts";
