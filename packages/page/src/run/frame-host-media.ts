// Images for the Locked_Frame (R12.5, R17.6; task 19.3).
//
// The frame has `img-src data:` and `connect-src 'none'`, so it can show an
// image only as a data: URL the Page hands it. For each image Block the Page
// asks the Media_Proxy (`GET /api/media?runId=&url=`, which fetches only
// allow-listed URLs that appeared in the Run's samples), decodes the bytes,
// draws them on a canvas whose longer side is at most MEDIA_MAX_SIDE (512)
// pixels and passes the frame the canvas's PNG data: URL, keyed by the
// Block's src. A request that throws or is answered 502 or 504 is tried
// once more after a short delay, with the same same-origin path and
// options; a 403 (a URL the proxy refuses) never is. An image that still
// cannot be fetched, or cannot be decoded, is left out, so the Renderer
// shows its alt text and the frame requests nothing.
//
// The browser parts (fetch, createImageBitmap, the canvas) are injected, so
// the size arithmetic, the request and the drawing calls are unit-tested in
// Node.

import { isImageDataUrl } from "@its-alive/shared/frame-protocol";

/** The longest side, in pixels, of an image the Page passes to the frame (R12.5). */
export const MEDIA_MAX_SIDE = 512;

/** The Media_Proxy path for one image of a Run. */
export function mediaRequestPath(runId: string, imageUrl: string): string {
  return `/api/media?runId=${encodeURIComponent(runId)}&url=${encodeURIComponent(imageUrl)}`;
}

/**
 * The drawn size of a `width` × `height` image: scaled down, keeping the
 * aspect ratio, so the longer side is at most `maxSide`; never scaled up;
 * each side at least 1 pixel. Undefined for a size that is not a positive
 * finite number.
 */
export function scaledSize(width: number, height: number, maxSide: number = MEDIA_MAX_SIDE): { readonly width: number; readonly height: number } | undefined {
  if (!(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0)) return undefined;
  const longer = Math.max(width, height);
  if (longer <= maxSide) return { width: Math.round(width) || 1, height: Math.round(height) || 1 };
  const factor = maxSide / longer;
  return {
    width: Math.min(maxSide, Math.max(1, Math.round(width * factor))),
    height: Math.min(maxSide, Math.max(1, Math.round(height * factor))),
  };
}

/** A decoded image. */
export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  close(): void;
}

/** The 2D drawing surface the scaler uses. */
export interface ScalingCanvas<I extends DecodedImage> {
  width: number;
  height: number;
  getContext(kind: "2d"): { drawImage(image: I, x: number, y: number, width: number, height: number): void } | null;
  toDataURL(type: "image/png"): string;
}

export interface MediaDependencies<I extends DecodedImage> {
  /** The Page's fetch; only same-origin /api/media requests are made with it. */
  fetch(path: string, init: RequestInit): Promise<Response>;
  /** Waits before an image's one retry; a setTimeout delay when absent. */
  sleep?(ms: number): Promise<void>;
  /** createImageBitmap in a browser. */
  decode(bytes: Blob): Promise<I>;
  /** A fresh canvas (document.createElement("canvas") in a browser). */
  createCanvas(): ScalingCanvas<I>;
}

/** Why one image was left out. */
export interface MediaFailure {
  readonly src: string;
  readonly reason: "http" | "not-image" | "decode" | "draw" | "network";
  readonly detail: string;
}

export interface MediaImages {
  /** Block src → data: URL of the scaled image, as RenderMessage.images. */
  readonly images: Readonly<Record<string, string>>;
  readonly failures: readonly MediaFailure[];
}

/** Draws one decoded image scaled to at most MEDIA_MAX_SIDE and returns the canvas's PNG data: URL. */
export function scaleToDataUrl<I extends DecodedImage>(image: I, createCanvas: () => ScalingCanvas<I>, maxSide: number = MEDIA_MAX_SIDE): string | undefined {
  const size = scaledSize(image.width, image.height, maxSide);
  if (size === undefined) return undefined;
  const canvas = createCanvas();
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (context === null) return undefined;
  context.drawImage(image, 0, 0, size.width, size.height);
  const url = canvas.toDataURL("image/png");
  return isImageDataUrl(url) ? url : undefined;
}

/**
 * Fetches, scales and encodes each distinct image src through the
 * Media_Proxy, one at a time. Never throws for one image; failures are
 * reported and the image is left out.
 */
export function loadFrameImages<I extends DecodedImage>(runId: string, sources: readonly string[], deps: MediaDependencies<I>): Promise<MediaImages> {
  return loadImages(
    [...new Set(sources)].map((src) => ({ src, path: mediaRequestPath(runId, src) })),
    deps,
  );
}

/** One image to load: the Block src it is shown for and the same-origin path its bytes come from. */
export interface ImageRequest {
  readonly src: string;
  readonly path: string;
}

/** How long the Page waits before an image's one retry. */
export const MEDIA_RETRY_DELAY_MS = 600;

/** The Server's answers worth one retry: the upstream failed (502) or timed out (504). A 403 and every other status are final. */
export const MEDIA_RETRY_STATUSES: ReadonlySet<number> = new Set([502, 504]);

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * One image's same-origin request, made at most twice: once, and once more
 * after MEDIA_RETRY_DELAY_MS when the fetch threw or the Server answered 502
 * or 504 (a museum host that timed out once often answers the next request).
 * The same path and options both times. Gives the last response, or the
 * last error.
 */
async function fetchWithOneRetry<I extends DecodedImage>(path: string, deps: MediaDependencies<I>): Promise<{ readonly response: Response } | { readonly error: unknown }> {
  const init: RequestInit = { method: "GET", credentials: "same-origin", cache: "no-store" };
  let outcome: { readonly response: Response } | { readonly error: unknown } = { error: new Error("not requested") };
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await (deps.sleep ?? defaultSleep)(MEDIA_RETRY_DELAY_MS);
    try {
      outcome = { response: await deps.fetch(path, init) };
    } catch (error: unknown) {
      outcome = { error };
      continue;
    }
    if (!MEDIA_RETRY_STATUSES.has(outcome.response.status) || attempt > 0) return outcome;
    // The first answer is dropped for the retry: free its body.
    outcome.response.body?.cancel().catch(() => undefined);
  }
  return outcome;
}

/**
 * Fetches, scales and encodes each image from its same-origin path, one at a
 * time: the Media_Proxy for a live Run, the Bundle_Store's image bytes for a
 * replay (replay.ts). A request that throws or is answered 502 or 504 is
 * tried once more (fetchWithOneRetry); a 403 never is. Never throws for one
 * image; failures are reported and the image is left out.
 */
export async function loadImages<I extends DecodedImage>(requests: readonly ImageRequest[], deps: MediaDependencies<I>): Promise<MediaImages> {
  const images: Record<string, string> = Object.create(null) as Record<string, string>;
  const failures: MediaFailure[] = [];
  const seen = new Set<string>();
  for (const { src, path } of requests) {
    if (seen.has(src)) continue;
    seen.add(src);
    const fetched = await fetchWithOneRetry(path, deps);
    if (!("response" in fetched)) {
      const { error } = fetched;
      failures.push({ src, reason: "network", detail: error instanceof Error ? error.message : String(error) });
      continue;
    }
    const { response } = fetched;
    if (!response.ok) {
      failures.push({ src, reason: "http", detail: `the Server answered ${String(response.status)} for ${path}` });
      continue;
    }
    const type = response.headers.get("content-type") ?? "";
    if (!type.toLowerCase().startsWith("image/")) {
      failures.push({ src, reason: "not-image", detail: `the Server answered ${type === "" ? "with no content type" : type} for ${path}` });
      continue;
    }
    let image: I;
    try {
      image = await deps.decode(await response.blob());
    } catch (error: unknown) {
      failures.push({ src, reason: "decode", detail: error instanceof Error ? error.message : String(error) });
      continue;
    }
    try {
      const url = scaleToDataUrl(image, () => deps.createCanvas());
      if (url === undefined) failures.push({ src, reason: "draw", detail: `the image (${String(image.width)}×${String(image.height)}) could not be drawn` });
      else images[src] = url;
    } catch (error: unknown) {
      failures.push({ src, reason: "draw", detail: error instanceof Error ? error.message : String(error) });
    } finally {
      image.close();
    }
  }
  return { images, failures };
}

/** The browser's dependencies: same-origin fetch, createImageBitmap and a document canvas. */
export function browserMediaDependencies(pageWindow: Window): MediaDependencies<ImageBitmap> {
  return {
    fetch: (path, init) => pageWindow.fetch(path, init),
    sleep: (ms) =>
      new Promise((resolve) => {
        pageWindow.setTimeout(resolve, ms);
      }),
    decode: (bytes) => pageWindow.createImageBitmap(bytes),
    createCanvas: () => pageWindow.document.createElement("canvas"),
  };
}

/** The src of every image Block in `blocks`, in order. */
export function imageSources(blocks: readonly unknown[]): string[] {
  const sources: string[] = [];
  for (const block of blocks) {
    if (typeof block !== "object" || block === null) continue;
    const kind = Object.getOwnPropertyDescriptor(block, "kind");
    const src = Object.getOwnPropertyDescriptor(block, "src");
    if (kind?.value === "image" && typeof src?.value === "string") sources.push(src.value);
  }
  return sources;
}
