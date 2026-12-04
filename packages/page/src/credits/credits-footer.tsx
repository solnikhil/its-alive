// The Page's credits: every Catalog_Entry's Credit_Line as a visible link,
// outside the Locked_Frame (R38, R2.11), behind the HUD's CREDITS button
// (one click). The button opens a scrollable dialog (../arcade/dialog.tsx)
// with every credit line, Open-Meteo's CC BY 4.0 licence link, the
// sunrise-sunset.org link, the lettering and how the app was built, plus
// whatever the run screen adds (the scoreboard's ALIVE / BURIED counts and
// the current Run's input credits). Closed is the default, and a level
// change closes it again. It is never an always-visible block.
//
// Test hooks: credits-toggle (the HUD button), credits-footer (the credit
// list's container inside the dialog), dialog-credits.

import { useState, type ReactElement, type ReactNode } from "react";
import { CATALOG, type CatalogEntry } from "@its-alive/shared";
import { ArcadeDialog } from "../arcade/dialog.tsx";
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

export interface CreditsButtonProps {
  /** The scene on screen: a change closes the dialog again. */
  readonly level: string;
  /** Drawn above the catalog's credit lines: the counts and the current Run's credits. */
  readonly children?: ReactNode;
  /** Where focus goes on close when the button cannot take it. */
  readonly fallbackFocus?: () => HTMLElement | null;
}

export function CreditsButton({ level, children, fallbackFocus }: CreditsButtonProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [shownLevel, setShownLevel] = useState(level);

  // A level change closes it, whenever it was opened; adjusting state during render avoids a flash of the open dialog.
  if (shownLevel !== level) {
    setShownLevel(level);
    setOpen(false);
  }

  const dialogProps = fallbackFocus === undefined ? {} : { fallbackFocus };
  return (
    <>
      <button
        type="button"
        className="hud__button credits__toggle"
        data-testid="credits-toggle"
        aria-label="Credits"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen(true);
        }}
      >
        Credits
      </button>
      <ArcadeDialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title="Credits"
        testId="credits"
        keepMounted
        {...dialogProps}
      >
        {children}
        <section className="credits" data-testid="credits-footer" aria-label="The APIs in the Morgue">
          <h3 className="credits__title">The APIs in the Morgue</h3>
          <ul className="credits__list">
            {CATALOG.map((entry) => (
              <CreditItem key={entry.id} entry={entry} />
            ))}
          </ul>
          <p className="credits__small">
            Lettering: Creepster by Sideshow (SIL Open Font License), Press Start 2P by CodeMan38 (SIL Open Font License) and Special Elite by Astigmatic (Apache License 2.0), served from this site. Sound synthesized in your browser. Built with Kiro for Kiroween 2026. Free to use, no ads.
          </p>
        </section>
      </ArcadeDialog>
    </>
  );
}
