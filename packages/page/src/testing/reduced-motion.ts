// Test support for the `page-dom` project: sets happy-dom's emulated
// `prefers-reduced-motion` preference, which its window.matchMedia reads, so
// a component test sees what a visitor whose system asks for reduced motion
// sees (R33.5, R34.2). The browser half is Playwright's emulateMedia.

interface HappyDomWindow {
  readonly happyDOM?: { readonly settings: { readonly device: { prefersReducedMotion: string } } };
}

export function emulateReducedMotion(reduce: boolean): void {
  const happyDOM = (window as unknown as HappyDomWindow).happyDOM;
  if (happyDOM === undefined) throw new Error("emulateReducedMotion runs only in the happy-dom test environment");
  happyDOM.settings.device.prefersReducedMotion = reduce ? "reduce" : "no-preference";
}
