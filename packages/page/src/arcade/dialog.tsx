// One dialog for the cabinet (credits, run log, certificate, cause of
// death): a native <dialog> opened modal, so the rest of the Page is inert
// while it is open and the browser keeps focus inside it. It is a scrollable
// panel sized to the monitor's screen (arcade.css .arcade-dialog).
//
// - Escape closes it (the browser's cancel event, and a keydown handler for
//   engines that send none), as does its CLOSE button.
// - On close, focus goes back to the control that opened it; when that
//   control has gone or is hidden (the Run moved on), to `fallbackFocus`,
//   the current scene's heading.
// - keepMounted draws the content while the dialog is closed too, so the
//   Page's test hooks inside it (the run log's repairs, the cause of death's
//   full error) stay in the document; a closed <dialog> is not rendered and
//   is hidden from assistive tech.
//
// Test hooks: dialog-<testId> on the <dialog>, dialog-close on its button.

import { useEffect, useLayoutEffect, useRef, type ReactElement, type ReactNode } from "react";

export interface ArcadeDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** The dialog's heading, P 1.25 in the arcade face. */
  readonly title: string;
  /** Its data-testid is dialog-<testId>. */
  readonly testId: string;
  /** Draw the content while closed as well. Default false. */
  readonly keepMounted?: boolean;
  /** Where focus goes on close when the opener can no longer take it. */
  readonly fallbackFocus?: () => HTMLElement | null;
  /** Tone of the heading: amber by default, red for the cause of death, green for the certificate. */
  readonly tone?: "amber" | "red" | "green";
  readonly children: ReactNode;
}

/** Whether an element can take focus back: still in the document, not hidden and not disabled. */
export function canTakeFocus(element: HTMLElement | null): element is HTMLElement {
  if (!element?.isConnected) return false;
  if (element.closest("[hidden], [inert]") !== null) return false;
  return !(element instanceof HTMLButtonElement && element.disabled);
}

export function ArcadeDialog({ open, onClose, title, testId, keepMounted = false, fallbackFocus, tone = "amber", children }: ArcadeDialogProps): ReactElement {
  const ref = useRef<HTMLDialogElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  const fallbackRef = useRef(fallbackFocus);
  useEffect(() => {
    onCloseRef.current = onClose;
    fallbackRef.current = fallbackFocus;
  });

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      try {
        if (typeof dialog.showModal === "function") dialog.showModal();
        else dialog.setAttribute("open", "");
      } catch {
        dialog.setAttribute("open", "");
      }
      closeButton.current?.focus();
    } else if (!open && dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
      const back = opener.current;
      opener.current = null;
      if (canTakeFocus(back)) back.focus();
      else fallbackRef.current?.()?.focus({ preventScroll: true });
    }
  }, [open]);

  // The browser's own Escape handling fires cancel: close through the Page's state instead.
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return undefined;
    const onCancel = (event: Event): void => {
      event.preventDefault();
      onCloseRef.current();
    };
    dialog.addEventListener("cancel", onCancel);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
    };
  }, []);

  const headingId = `dialog-${testId}-title`;
  return (
    <dialog
      ref={ref}
      className="arcade-dialog"
      data-testid={`dialog-${testId}`}
      data-tone={tone}
      aria-labelledby={headingId}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
      }}
    >
      <div className="arcade-dialog__bar">
        <h2 className="arcade-dialog__title" id={headingId}>
          {title}
        </h2>
        <button
          ref={closeButton}
          type="button"
          className="arcade-button arcade-button--small"
          data-testid="dialog-close"
          onClick={() => {
            onCloseRef.current();
          }}
        >
          Close
          <span className="arcade-key" aria-hidden="true">
            Esc
          </span>
        </button>
      </div>
      <div className="arcade-dialog__body">{open || keepMounted ? children : null}</div>
    </dialog>
  );
}
