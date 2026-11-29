// The Page's frame host (R15.2, R15.6). Task 14.2 ships the embed; task 19.3
// adds the Port handshake, the Fetch_Log and media handling here.
//
// The embed is exactly `<iframe sandbox="allow-scripts"
// referrerpolicy="no-referrer" src="/frame">`. The attribute values are
// written as literals, not through constants, so scripts/check-csp-hashes.ts
// (run by `npm run build`) can read them from the source and fail the build
// on any extra sandbox token or permission-granting attribute (R15.7), and
// the frame-policy guard hook can block such an edit before it is written.
// Never add a sandbox token or another attribute that grants a permission
// (sandbox-rules.md).

import { createElement, type ReactElement } from "react";
import { FRAME_PATH } from "@its-alive/frame/policy";

export interface LockedFrameProps {
  /** Accessible name of the frame. */
  readonly title: string;
}

/** The Locked_Frame embed. The document at FRAME_PATH is identical for every creature (R15.1). */
export function LockedFrame({ title }: LockedFrameProps): ReactElement {
  return createElement("iframe", {
    sandbox: "allow-scripts",
    referrerPolicy: "no-referrer",
    src: FRAME_PATH,
    title,
  });
}
