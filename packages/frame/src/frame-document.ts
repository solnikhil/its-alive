// The Locked_Frame document (R15.1, R15.4): one static HTML file with exactly
// one inline script and one inline stylesheet, loading nothing else.
//
// `renderFrameDocument` is what the frame build (scripts/build-frame.ts)
// writes; `readFrameDocument` is what the CSP check, `csp:update` and the
// smoke script use to find the exact text the browser hashes. The browser
// hashes the characters between `<script>` and `</script>` (and between
// `<style>` and `</style>`) exactly as they appear in the file, so the
// reader returns those characters unchanged, and the renderer refuses any
// content the HTML parser would end early.

export interface FrameDocumentParts {
  /** The inline script, exactly as it appears between `<script>` and `</script>`. */
  readonly script: string;
  /** The inline stylesheet, exactly as it appears between `<style>` and `</style>`. */
  readonly style: string;
}

export class FrameDocumentError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`the Locked_Frame document is not valid:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
    this.name = "FrameDocumentError";
    this.problems = problems;
  }
}

const TITLE = "IT'S ALIVE! Locked_Frame";

/** The whole document. The script comes last in the body, so it runs after the body exists. */
export function renderFrameDocument(parts: FrameDocumentParts): string {
  const problems = [...unsafeScriptText(parts.script), ...unsafeStyleText(parts.style)];
  if (problems.length > 0) throw new FrameDocumentError(problems);
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${TITLE}</title>`,
    `<style>${parts.style}</style>`,
    "</head>",
    "<body>",
    `<script>${parts.script}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/** Text that would end or confuse an inline `<script>` element early in the HTML parser. */
function unsafeScriptText(script: string): string[] {
  const problems: string[] = [];
  if (/<\/script/i.test(script)) problems.push("the inline script contains </script");
  if (script.includes('<!--')) problems.push("the inline script contains <!--");
  if (/<script/i.test(script)) problems.push("the inline script contains <script");
  return problems;
}

function unsafeStyleText(style: string): string[] {
  return /<\/style/i.test(style) ? ["the inline stylesheet contains </style"] : [];
}

/** Tags that load or embed something, which the frame must never contain (R15.3: it loads nothing). */
const FORBIDDEN_TAGS = ["link", "img", "iframe", "frame", "object", "embed", "base", "source", "video", "audio", "picture", "svg", "form", "template", "noscript"];

/**
 * Finds the inline script and stylesheet and checks the rest of the document
 * loads nothing: exactly one `<script>` and one `<style>`, both without
 * attributes; no element that loads or embeds a resource; no `src`, `href`,
 * `style` or `on*` attribute; no `<meta http-equiv>` (a meta CSP cannot carry
 * `sandbox` or `frame-ancestors`, so the policy must come from the header).
 * Throws FrameDocumentError listing every problem.
 */
export function readFrameDocument(html: string): FrameDocumentParts {
  const problems: string[] = [];
  const scripts = elements(html, "script");
  const styles = elements(html, "style");
  if (scripts.length !== 1) problems.push(`expected exactly one <script> element, found ${scripts.length}`);
  if (styles.length !== 1) problems.push(`expected exactly one <style> element, found ${styles.length}`);
  for (const element of [...scripts, ...styles]) {
    if (element.attributes.trim() !== "") problems.push(`<${element.tag}> must have no attributes, found "${element.attributes.trim()}"`);
    if (!element.closed) problems.push(`<${element.tag}> is not closed`);
  }

  // Everything outside the script and style bodies is markup.
  let markup = html;
  for (const element of [...scripts, ...styles].sort((a, b) => b.bodyStart - a.bodyStart)) {
    markup = markup.slice(0, element.bodyStart) + markup.slice(element.bodyEnd);
  }
  for (const tag of FORBIDDEN_TAGS) {
    if (new RegExp(`<${tag}[\\s/>]`, "i").test(markup)) problems.push(`the document contains a <${tag}> element`);
  }
  if (/<meta[^>]*http-equiv/i.test(markup)) problems.push("the document contains <meta http-equiv>; the Frame_Policy must come from the response header");
  for (const match of markup.matchAll(/<[a-z][^>]*>/gi)) {
    const attributes = match[0].replace(/^<[a-z][a-z0-9-]*/i, "");
    for (const attribute of attributes.matchAll(/(?:^|\s)([a-z][a-z0-9-]*)(?=\s*=|\s|\/?>|$)/gi)) {
      const name = (attribute[1] ?? "").toLowerCase();
      if (name === "src" || name === "href" || name === "style" || name === "srcset" || name.startsWith("on")) {
        problems.push(`the document has a "${name}" attribute in ${match[0]}`);
      }
    }
  }

  const script = scripts[0];
  const style = styles[0];
  if (script !== undefined) problems.push(...unsafeScriptText(html.slice(script.bodyStart, script.bodyEnd)));
  if (problems.length > 0 || script === undefined || style === undefined) throw new FrameDocumentError(problems);
  return { script: html.slice(script.bodyStart, script.bodyEnd), style: html.slice(style.bodyStart, style.bodyEnd) };
}

interface FoundElement {
  readonly tag: string;
  readonly attributes: string;
  readonly bodyStart: number;
  readonly bodyEnd: number;
  readonly closed: boolean;
}

/** Raw-text elements (`script`, `style`): the body runs to the first matching end tag, as the HTML parser reads it. */
function elements(html: string, tag: "script" | "style"): FoundElement[] {
  const found: FoundElement[] = [];
  const open = new RegExp(`<${tag}(?=[\\s/>])([^>]*)>`, "gi");
  const close = new RegExp(`</${tag}[\\s/>]`, "gi");
  let match: RegExpExecArray | null;
  while ((match = open.exec(html)) !== null) {
    const bodyStart = match.index + match[0].length;
    close.lastIndex = bodyStart;
    const end = close.exec(html);
    const bodyEnd = end === null ? html.length : end.index;
    found.push({ tag, attributes: match[1] ?? "", bodyStart, bodyEnd, closed: end !== null });
    open.lastIndex = end === null ? html.length : end.index + end[0].length;
  }
  return found;
}
