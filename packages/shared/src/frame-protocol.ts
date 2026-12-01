// The protocol between the Page and the Locked_Frame (R17; design.md
// "Locked_Frame, Harness and the Port protocol"). Types, fixed data and
// validators only; the frame runtime (packages/frame/src/runtime.ts) and the
// Page's frame host (packages/page/src/run/frame-host.ts) both import it.
//
// The handshake uses two window messages and nothing else:
//
//   frame → Page   "ready"   once, when the frame has loaded (R17.1)
//   Page → frame   "port"    once, with exactly one transferred MessagePort,
//                            only after a "ready" whose source is the frame's
//                            own window and whose origin is "null" (R17.2)
//
// After the transfer every message travels over the Port (R17.4), as plain
// data (never functions, code to evaluate in the Page, or HTML):
//
//   Page → frame   init         the Creature_Code of the current Attempt
//   Page → frame   exec         start one Execution: mode, action?, state?
//   frame → Page   fetch        the creature called alive.fetch(slot) (R17.5)
//   Page → frame   fetchResult  the matching Trimmed_Sample, after the Page
//                               logged the request in its Fetch_Log
//   frame → Page   result       view's raw value and the JSON-checked state
//   frame → Page   fault        a Harness fault, the 10 s watchdog's timeout
//                               (R16.5) or a CSP violation (R18.2)
//   frame → Page   frameError   the frame, not the creature, could not run the
//                               Execution (no Blob worker in this engine, a
//                               Harness error, a broken message)
//   Page → frame   render       Block_Checker-approved blocks, the data:
//                               URLs of their images (R12.5, R33.3) and the
//                               creature's mood from its checked meta (R33.7)
//   frame → Page   action       a rendered button was activated (R33.6)
//
// Two choices tighten the design's table. `init` carries only the
// Creature_Code: the frame prepends its own build-time Harness, so the Page
// cannot make it run any other Harness. And `init` carries no samples: every
// Trimmed_Sample reaches the frame through a `fetchResult` the Page sent after
// recording the `fetch` in its Fetch_Log, so the Fetch_Log sees every read
// (R17.5, R17.6). Image data: URLs travel with `render`, because the Page
// fetches and scales only the images the checked blocks show (R12.5).
//
// `execId` ties every message to one Execution. The Page numbers Executions
// and drops anything that names another one, so a late message from an
// Execution that already ended cannot leak into the next.
//
// Everything a frame → Page message carries can be creature-influenced, so
// the Page validates each with `parseFrameMessage` and trusts no verdict or
// claim from the frame (sandbox-rules.md). The frame validates each Page
// message with `parsePageMessage`.

import type { CreatureFunction, Mood, SampleSlot } from "./creature-contract.ts";
import { BLOCK_LIMITS, HARNESS_LIMITS, isCreatureFunction, isMood, isSampleSlot } from "./creature-contract.ts";
import type { ExecutionMode } from "./harness-protocol.ts";
import { EXECUTION_MODES, HARNESS_PROTOCOL_LIMITS, isJsonValue } from "./harness-protocol.ts";
import type { JsonValue } from "./types.ts";
import type { FaultKind } from "./verdict.ts";
import { FAULT_KINDS } from "./verdict.ts";

// ---------------------------------------------------------------------------
// Window messages (the handshake)

/** The one window message the frame sends, once, when it has loaded (R17.1). */
export const FRAME_READY_MESSAGE = "ready";
/** The one window message the Page sends, once, carrying the transferred Port (R17.2). */
export const FRAME_PORT_MESSAGE = "port";
/** The origin of every message from the Locked_Frame: its sandbox has no allow-same-origin, so its origin is opaque. */
export const FRAME_MESSAGE_ORIGIN = "null";

// ---------------------------------------------------------------------------
// Limits

export const FRAME_PROTOCOL_LIMITS = {
  /** Largest Creature_Code `init` carries. A 2,000-token generation is far smaller. */
  maxCreatureCodeChars: 256 * 1024,
  /** Largest button action carried in `exec` and `action`. */
  maxActionChars: 2_000,
  /** Largest image data: URL `render` carries; a 512 px PNG is well inside it (R12.5). */
  maxImageDataUrlChars: 4 * 1024 * 1024,
  /** At most one image per Block. */
  maxImages: BLOCK_LIMITS.maxBlocks,
  /** Fault and error messages (R18.5). */
  maxMessageChars: HARNESS_LIMITS.maxErrorMessageChars,
  maxErrorNameChars: HARNESS_PROTOCOL_LIMITS.maxErrorNameChars,
} as const;

/** The prefix every image URL `render` carries must have: images arrive only as data: URLs (R15.3 img-src data:, R33.3). */
export const IMAGE_DATA_URL_PREFIX = "data:image/";

// ---------------------------------------------------------------------------
// Page → frame

export interface InitMessage {
  readonly type: "init";
  /** The Creature_Code; the frame runs its own Harness in front of it (R16.1). */
  readonly creatureCode: string;
}

interface ExecBase {
  readonly type: "exec";
  readonly execId: number;
}
export type ExecMessage =
  | (ExecBase & { readonly mode: "setup" })
  | (ExecBase & { readonly mode: "on"; readonly action: string; readonly state: JsonValue })
  | (ExecBase & { readonly mode: "view"; readonly state: JsonValue });

export interface FetchResultMessage {
  readonly type: "fetchResult";
  readonly execId: number;
  readonly requestId: number;
  readonly slot: SampleSlot;
  readonly sample: JsonValue;
}

export interface RenderMessage {
  readonly type: "render";
  /** Blocks the Page's Block_Checker accepted. The Renderer still reads every field defensively. */
  readonly blocks: readonly unknown[];
  /** Image Block src → the data: URL of the Page-scaled image (R12.5). An image with no entry is drawn as its alt text. */
  readonly images: Readonly<Record<string, string>>;
  /**
   * The creature's mood, as the Page's Parse_Check read it from `meta` (or
   * as the Bundle stores it): the Renderer draws the three moods with their
   * own colour, type and motion (R33.7). One of MOODS, nothing else.
   */
  readonly mood: Mood;
}

export type PageToFrameMessage = InitMessage | ExecMessage | FetchResultMessage | RenderMessage;

// ---------------------------------------------------------------------------
// Frame → Page

export interface FrameFetchMessage {
  readonly type: "fetch";
  readonly execId: number;
  readonly requestId: number;
  readonly slot: SampleSlot;
}

export interface FrameResultMessage {
  readonly type: "result";
  readonly execId: number;
  readonly mode: ExecutionMode;
  /** What `view` returned, unchecked; the Page runs the Block_Checker on it. */
  readonly blocks: unknown;
  readonly state: JsonValue;
}

export interface FrameFaultMessage {
  readonly type: "fault";
  /** The Execution it ended, or null for a CSP violation seen while no Execution ran. */
  readonly execId: number | null;
  readonly kind: FaultKind;
  readonly errorName: string;
  /** At most FRAME_PROTOCOL_LIMITS.maxMessageChars (R18.5). */
  readonly message: string;
  readonly fn: CreatureFunction | null;
}

/** Why the frame could not run an Execution. None of these is the creature's fault, and none may count as passing. */
export const FRAME_ERROR_REASONS = [
  "worker-unavailable", // this engine could not start the Blob Creature_Worker (design departure 5)
  "harness-error", // the Harness reported harnessError or sent a malformed message
  "protocol", // the frame received a message it could not read
  "busy", // an exec or init arrived while an Execution was running
  "no-creature", // an exec arrived before any init
] as const;
export type FrameErrorReason = (typeof FRAME_ERROR_REASONS)[number];

export interface FrameErrorMessage {
  readonly type: "frameError";
  readonly execId: number | null;
  readonly reason: FrameErrorReason;
  readonly message: string;
}

export interface FrameActionMessage {
  readonly type: "action";
  readonly action: string;
}

export type FrameToPageMessage = FrameFetchMessage | FrameResultMessage | FrameFaultMessage | FrameErrorMessage | FrameActionMessage;
export type FrameTerminalMessage = FrameResultMessage | FrameFaultMessage | FrameErrorMessage;

// ---------------------------------------------------------------------------
// Validation

const isFaultKind = (value: unknown): value is FaultKind => (FAULT_KINDS as readonly unknown[]).includes(value);
const isMode = (value: unknown): value is ExecutionMode => (EXECUTION_MODES as readonly unknown[]).includes(value);
const isFrameErrorReason = (value: unknown): value is FrameErrorReason => (FRAME_ERROR_REASONS as readonly unknown[]).includes(value);

/** Reads an own data property without running a getter. */
function ownData(record: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

function isRecord(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

/** True for a data: URL of an image within the size limit. */
export function isImageDataUrl(value: unknown): value is string {
  return isBoundedString(value, FRAME_PROTOCOL_LIMITS.maxImageDataUrlChars) && value.startsWith(IMAGE_DATA_URL_PREFIX);
}

function parseImages(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length > FRAME_PROTOCOL_LIMITS.maxImages) return undefined;
  const images: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const key of keys) {
    if (typeof key !== "string") return undefined;
    const url = ownData(value, key);
    if (!isImageDataUrl(url)) return undefined;
    images[key] = url;
  }
  return images;
}

/** Validates one message the frame received over the Port. Undefined when it is not a well-formed PageToFrameMessage. */
export function parsePageMessage(value: unknown): PageToFrameMessage | undefined {
  if (!isRecord(value)) return undefined;
  switch (ownData(value, "type")) {
    case "init": {
      const creatureCode = ownData(value, "creatureCode");
      if (!isBoundedString(creatureCode, FRAME_PROTOCOL_LIMITS.maxCreatureCodeChars)) return undefined;
      return { type: "init", creatureCode };
    }
    case "exec": {
      const execId = ownData(value, "execId");
      const mode = ownData(value, "mode");
      if (!isId(execId) || !isMode(mode)) return undefined;
      if (mode === "setup") return { type: "exec", execId, mode };
      const state = ownData(value, "state");
      if (!isJsonValue(state)) return undefined;
      if (mode === "view") return { type: "exec", execId, mode, state };
      const action = ownData(value, "action");
      if (!isBoundedString(action, FRAME_PROTOCOL_LIMITS.maxActionChars)) return undefined;
      return { type: "exec", execId, mode, action, state };
    }
    case "fetchResult": {
      const execId = ownData(value, "execId");
      const requestId = ownData(value, "requestId");
      const slot = ownData(value, "slot");
      const sample = ownData(value, "sample");
      if (!isId(execId) || !isId(requestId) || !isSampleSlot(slot) || !isJsonValue(sample)) return undefined;
      return { type: "fetchResult", execId, requestId, slot, sample };
    }
    case "render": {
      const blocks = ownData(value, "blocks");
      const images = parseImages(ownData(value, "images"));
      const mood = ownData(value, "mood");
      if (!Array.isArray(blocks) || blocks.length > BLOCK_LIMITS.maxBlocks || images === undefined || !isMood(mood)) return undefined;
      const copy: unknown[] = [];
      for (let i = 0; i < blocks.length; i++) {
        const block = ownData(blocks, String(i));
        if (!isRecord(block)) return undefined;
        copy.push(block);
      }
      return { type: "render", blocks: copy, images, mood };
    }
    default:
      return undefined;
  }
}

/** Validates one message the Page received over the Port. Undefined when it is not a well-formed FrameToPageMessage. */
export function parseFrameMessage(value: unknown): FrameToPageMessage | undefined {
  if (!isRecord(value)) return undefined;
  switch (ownData(value, "type")) {
    case "fetch": {
      const execId = ownData(value, "execId");
      const requestId = ownData(value, "requestId");
      const slot = ownData(value, "slot");
      if (!isId(execId) || !isId(requestId) || !isSampleSlot(slot)) return undefined;
      return { type: "fetch", execId, requestId, slot };
    }
    case "result": {
      const execId = ownData(value, "execId");
      const mode = ownData(value, "mode");
      const state = ownData(value, "state");
      if (!isId(execId) || !isMode(mode) || !isJsonValue(state)) return undefined;
      return { type: "result", execId, mode, blocks: ownData(value, "blocks"), state };
    }
    case "fault": {
      const execId = ownData(value, "execId");
      const kind = ownData(value, "kind");
      const errorName = ownData(value, "errorName");
      const message = ownData(value, "message");
      const fn = ownData(value, "fn");
      if (execId !== null && !isId(execId)) return undefined;
      if (!isFaultKind(kind)) return undefined;
      if (!isBoundedString(errorName, FRAME_PROTOCOL_LIMITS.maxErrorNameChars)) return undefined;
      if (!isBoundedString(message, FRAME_PROTOCOL_LIMITS.maxMessageChars)) return undefined;
      if (fn !== null && !isCreatureFunction(fn)) return undefined;
      return { type: "fault", execId, kind, errorName, message, fn };
    }
    case "frameError": {
      const execId = ownData(value, "execId");
      const reason = ownData(value, "reason");
      const message = ownData(value, "message");
      if (execId !== null && !isId(execId)) return undefined;
      if (!isFrameErrorReason(reason) || !isBoundedString(message, FRAME_PROTOCOL_LIMITS.maxMessageChars)) return undefined;
      return { type: "frameError", execId, reason, message };
    }
    case "action": {
      const action = ownData(value, "action");
      if (!isBoundedString(action, FRAME_PROTOCOL_LIMITS.maxActionChars)) return undefined;
      return { type: "action", action };
    }
    default:
      return undefined;
  }
}

/** True for the messages that end an Execution. */
export function isFrameTerminalMessage(message: FrameToPageMessage): message is FrameTerminalMessage {
  return message.type === "result" || message.type === "fault" || message.type === "frameError";
}

/** Cuts `text` to at most `max` UTF-16 code units without splitting a surrogate pair. */
export function clipMessage(text: string, max: number = FRAME_PROTOCOL_LIMITS.maxMessageChars): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(max - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, max - 1) : cut;
}
