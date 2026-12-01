// Test support for the `page-dom` project: what a visitor's browser and
// system would set, emulated through happy-dom's own settings, which its
// window.matchMedia and its style engine's media queries read.
//
// - emulateReducedMotion: the `prefers-reduced-motion` preference (R33.5,
//   R34.2). The browser half is Playwright's emulateMedia.
// - emulateViewportWidth: the window's width, for the Panels' 1,024 px
//   layout rule (R32.1). The browser half is Playwright's setViewportSize.

interface HappyDomWindow {
  readonly happyDOM?: {
    readonly settings: { readonly device: { prefersReducedMotion: string } };
    setViewport(viewport: { width: number; height: number }): void;
  };
}

function happyDom(): NonNullable<HappyDomWindow["happyDOM"]> {
  const api = (window as unknown as HappyDomWindow).happyDOM;
  if (api === undefined) throw new Error("the emulation helpers run only in the happy-dom test environment");
  return api;
}

export const DEFAULT_VIEWPORT = { width: 1024, height: 768 } as const;

export function emulateReducedMotion(reduce: boolean): void {
  happyDom().settings.device.prefersReducedMotion = reduce ? "reduce" : "no-preference";
}

export function emulateViewportWidth(width: number): void {
  happyDom().setViewport({ width, height: DEFAULT_VIEWPORT.height });
}
