// The build-time Locked_Frame check (task 13.2, R15.4-R15.7), as a pure
// function over file contents. scripts/check-csp-hashes.ts reads the files
// and runs it as the last step of `npm run build`.
//
// It fails when:
// - the served copies differ from their sources (packages/page/dist/_headers
//   vs public/_headers, packages/page/dist/frame.html vs the frame build);
// - the frame document has anything but one inline script and one inline
//   stylesheet, or loads anything;
// - the Frame_Policy that reaches /frame is not R15.3 verbatim (naming each
//   extra or missing token), or its hashes differ from the document's
//   (printing expected and actual), or the Page path lacks its headers;
// - any iframe in the Page's source is not exactly the Locked_Frame embed
//   (naming each extra sandbox token or attribute), or there is no embed.

import { readFrameDocument, FrameDocumentError } from "../../packages/frame/src/frame-document.ts";
import { cspSha256 } from "../../packages/frame/src/frame-policy.ts";
import { compareFrameHashes, readFrameDelivery } from "./frame-delivery.ts";
import { scanIframeEmbeds, type SourceText } from "./iframe-embed.ts";

export interface CspCheckInput {
  /** public/_headers. */
  readonly headers: string;
  /** The `_headers` the assets directory serves (packages/page/dist/_headers); undefined when missing. */
  readonly servedHeaders: string | undefined;
  /** The frame build's document (packages/frame/dist/frame.html); undefined when missing. */
  readonly frameDocument: string | undefined;
  /** The document the assets directory serves on /frame (packages/page/dist/frame.html); undefined when missing. */
  readonly servedFrameDocument: string | undefined;
  /** The Page's source files and index.html. */
  readonly pageSources: readonly SourceText[];
}

export interface CspCheckResult {
  readonly problems: readonly string[];
  /** The document's own hashes, when it could be read. */
  readonly hashes: { readonly script: string; readonly style: string } | undefined;
  readonly embeds: number;
}

export async function checkCsp(input: CspCheckInput): Promise<CspCheckResult> {
  const problems: string[] = [];

  if (input.servedHeaders === undefined) problems.push("packages/page/dist/_headers is missing; run `npm run build` (Vite copies public/_headers there)");
  else if (input.servedHeaders !== input.headers) problems.push("packages/page/dist/_headers differs from public/_headers; run `npm run build`");

  if (input.frameDocument === undefined) problems.push("packages/frame/dist/frame.html is missing; run `npm run build`");
  if (input.servedFrameDocument === undefined) problems.push("packages/page/dist/frame.html is missing; run `npm run build`");
  else if (input.frameDocument !== undefined && input.servedFrameDocument !== input.frameDocument) {
    problems.push("packages/page/dist/frame.html differs from packages/frame/dist/frame.html; the Page build must copy it byte-for-byte");
  }

  let hashes: { script: string; style: string } | undefined;
  const document = input.servedFrameDocument ?? input.frameDocument;
  if (document !== undefined) {
    try {
      const parts = readFrameDocument(document);
      hashes = { script: await cspSha256(parts.script), style: await cspSha256(parts.style) };
    } catch (error: unknown) {
      if (!(error instanceof FrameDocumentError)) throw error;
      problems.push(...error.problems.map((problem) => `frame.html: ${problem}`));
    }
  }

  const delivery = readFrameDelivery(input.servedHeaders ?? input.headers);
  problems.push(...delivery.problems);
  if (hashes !== undefined && delivery.reading?.problems.length === 0) {
    problems.push(...compareFrameHashes(delivery, hashes).problems);
  }

  const scan = scanIframeEmbeds(input.pageSources);
  problems.push(...scan.problems);
  if (scan.embeds.length === 0) problems.push("no Locked_Frame iframe embed found in packages/page/src (R15.2)");

  return { problems, hashes, embeds: scan.embeds.length };
}
