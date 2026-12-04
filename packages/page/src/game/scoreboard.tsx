// The session scoreboard in the header (game restyle): how many creatures
// lived and how many were buried in this browser. The counts live in
// localStorage only (game.ts); nothing goes to the Server.
//
// Test hooks: scoreboard, scoreboard-alive, scoreboard-buried.

import type { ReactElement } from "react";
import type { Scoreboard as ScoreboardCounts } from "./game.ts";
import "./game.css";

export function Scoreboard({ board }: { readonly board: ScoreboardCounts }): ReactElement {
  return (
    <dl className="scoreboard" data-testid="scoreboard" aria-label="Your scoreboard in this browser">
      <div className="scoreboard__cell scoreboard__cell--alive">
        <dt className="scoreboard__name">Alive</dt>
        <dd className="scoreboard__count" data-testid="scoreboard-alive">
          {String(board.alive).padStart(2, "0")}
        </dd>
      </div>
      <div className="scoreboard__cell scoreboard__cell--buried">
        <dt className="scoreboard__name">Buried</dt>
        <dd className="scoreboard__count" data-testid="scoreboard-buried">
          {String(board.buried).padStart(2, "0")}
        </dd>
      </div>
    </dl>
  );
}
