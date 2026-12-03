// A Credit_Line, drawn outside the Locked_Frame (task 29.1, in part; R38.1-
// R38.3, R2.11). An entry whose Credit_Line has a link is shown as a visible
// link to it: sunrise-sunset.org, Open-Meteo's CC BY 4.0 credit and the
// other providers' pages. One without a link is plain text. The text is a
// React text child, so it never becomes markup.
//
// Used by the run screen's inputs list (panels/panels.tsx). Replays and the
// Gallery reuse it when they are built (task 28).

import type { ReactElement } from "react";
import type { CreditLine } from "@its-alive/shared";
import "./credit-line.css";

/**
 * The href for a Credit_Line's link, or null when it has none or it is not an
 * absolute http(s) URL. The Catalog validates links at build time; this
 * re-checks what arrived from the Server before it becomes an href.
 */
export function creditHref(credit: CreditLine): string | null {
  if (typeof credit.link !== "string") return null;
  try {
    const url = new URL(credit.link);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** One Credit_Line, after a space: a link when it has a valid one, plain text otherwise. Test id `input-credit`. */
export function CreditText({ credit }: { readonly credit: CreditLine }): ReactElement {
  const href = creditHref(credit);
  return (
    <span className="inputs__credit" data-testid="input-credit">
      {" "}
      {href === null ? (
        credit.text
      ) : (
        <a className="credit-link" href={href} target="_blank" rel="noopener noreferrer">
          {credit.text}
        </a>
      )}
    </span>
  );
}
