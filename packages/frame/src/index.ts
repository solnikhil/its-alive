// Entry point of @its-alive/frame: the Harness, the frame runtime and the
// Renderer. The Harness is also reachable as `@its-alive/frame/harness` for
// hosts that need only the Harness string.
export { HARNESS_SOURCE, buildHarnessSource } from "./harness.ts";
export { FRAME_WATCHDOG_MS, describePolicyViolation, isPortTransfer, startFrameRuntime } from "./runtime.ts";
export type { CreatureWorker, CreatureWorkerEvents, FramePort, FrameRenderer, FrameRuntime, FrameRuntimeHost, FrameWindowMessage, PolicyViolation } from "./runtime.ts";
export { RENDERER_TAGS, createRenderer } from "./renderer.ts";
export type { RendererDocument, RendererElement, RendererTag } from "./renderer.ts";
