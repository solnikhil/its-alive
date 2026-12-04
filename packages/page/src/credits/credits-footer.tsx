// The Page's credits: every Catalog_Entry's Credit_Line as a visible link,
// outside the Locked_Frame (R38, R2.11), behind one small, quiet CREDITS
// button at the foot of every screen. Closed is the default on every screen
// and after every level change. The run screen's inputs list also shows the
// two credits of the Run in progress (credit-line.tsx), always visible.
// Open-Meteo's credit also links the CC BY 4.0 licence. The open panel also
// credits the three self-hosted fonts and says how the app was built.

import { useEffect, useRef, useState, type ReactElement } from "react";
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

export function CreditsFooter({ level }: { readonly level: string }): ReactElement {
  const [open, setOpen] = useState(false);
  const [shownLevel, setShownLevel] = useState(level);
  const toggleRef = useRef<HTMLButtonElement | null>(null);

  // Closed on every screen: a level change closes it again, whenever it was
  // opened. Adjusting state during render keeps the closed default without a
  // flash of the open panel on the new level.
  if (shownLevel !== level) {
    setShownLevel(level);
    setOpen(false);
  }

  // Escape closes the open panel and returns focus to the button.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggleRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <footer className="credits" data-testid="credits-footer" aria-label="Credits">
      <button
        ref={toggleRef}
        type="button"
        className="credits__toggle"
        data-testid="credits-toggle"
        aria-label="Credits"
        aria-expanded={open}
        aria-controls={open ? "credits-panel" : undefined}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        Credits
      </button>
      {open ? (
        <div className="credits__panel" id="credits-panel">
          <ul className="credits__list">
            {CATALOG.map((entry) => (
              <CreditItem key={entry.id} entry={entry} />
            ))}
          </ul>
          <p className="credits__small">
            Lettering: Creepster by Sideshow (SIL Open Font License), Press Start 2P by CodeMan38 (SIL Open Font License) and Special Elite by Astigmatic (Apache License 2.0), served from this site. Sound synthesized in your browser. Built with Kiro for Kiroween 2026. Free to use, no ads.
          </p>
        </div>
      ) : null}
    </footer>
  );
}
