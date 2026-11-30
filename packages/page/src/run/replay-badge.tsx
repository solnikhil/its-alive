// The "failed to replay" badge (task 22.5; R30.5). Drawn by the Page,
// outside the Locked_Frame, beside a creature whose replay did not match its
// Bundle or reported a fault. The reason is the check 6 error text; React
// inserts it as a text node, never as markup.

import type { ReactElement } from "react";
import { FAILED_TO_REPLAY } from "./replay.ts";

export interface FailedToReplayBadgeProps {
  /** Why the replay failed: the first difference or fault. */
  readonly reason: string;
}

export function FailedToReplayBadge({ reason }: FailedToReplayBadgeProps): ReactElement {
  return (
    <p className="replay-failed" role="status">
      <span className="replay-failed__gravestone" aria-hidden="true">
        🪦
      </span>{" "}
      <strong>{FAILED_TO_REPLAY}</strong>
      <span className="replay-failed__reason">{reason}</span>
    </p>
  );
}
