// The Page's footer: every Catalog_Entry's Credit_Line as a visible link,
// always on screen below the lab, outside the Locked_Frame (R38, R2.11).
// The run screen's inputs list also shows the two credits of the Run in
// progress (credit-line.tsx). Open-Meteo's credit also links the CC BY 4.0
// licence. The footer also credits the three self-hosted fonts and says how
// the app was built.

import type { ReactElement } from "react";
import { CATALOG, type CatalogEntry } from "@its-alive/shared";
import { creditHref } from "./credit-line.tsx";
import "./credits-footer.css";

/** The licence Open-Meteo's free tier requires credit under. */
export const CC_BY_4_URL = "https://creativecommons.org/licenses/by/4.0/";

function CreditItem({ entry }: { readonly entry: CatalogEntry }): ReactElement {
  const href = creditHref(entry.creditLine);
  return (
    <li className="credits__item" data-entry-id={entry.id} data-dead={entry.alive ? "false" : "true"}>
      {href === null ? (
        entry.creditLine.text
      ) : (
        <a className="credit-link" href={href} target="_blank" rel="noopener noreferrer">
          {entry.creditLine.text}
        </a>
      )}
      {entry.id === "open-meteo" ? (
        <>
          {" "}
          <a className="credit-link" href={CC_BY_4_URL} target="_blank" rel="noopener noreferrer">
            Licence: CC BY 4.0
          </a>
        </>
      ) : null}
    </li>
  );
}

export function CreditsFooter(): ReactElement {
  return (
    <footer className="credits" data-testid="credits-footer" aria-label="Credits">
      <h2 className="credits__title lab-tag">Body parts supplied by</h2>
      <ul className="credits__list">
        {CATALOG.map((entry) => (
          <CreditItem key={entry.id} entry={entry} />
        ))}
      </ul>
      <p className="credits__small">
        Lettering: Creepster by Sideshow (SIL Open Font License), Press Start 2P by CodeMan38 (SIL Open Font License) and Special Elite by Astigmatic (Apache License 2.0), served from this site. Sound synthesized in your browser. Built with Kiro for Kiroween 2026. Free to use, no ads.
      </p>
    </footer>
  );
}
