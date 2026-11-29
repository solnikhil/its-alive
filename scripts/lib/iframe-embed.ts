// Reads every iframe embed in the Page's source and checks it is exactly the
// Locked_Frame embed (R15.2, R15.6, R15.7; sandbox-rules.md "Iframe embed"):
// `sandbox="allow-scripts"` and `referrerpolicy="no-referrer"` written as
// literals, a `src`, and no attribute that grants a permission.
//
// An embed is a JSX `<iframe>` or a `createElement("iframe", { ... })` call
// with an object literal. Anything the check cannot read is a problem rather
// than a pass: a spread, a computed sandbox value, an iframe made with
// `document.createElement`, `setAttribute` with an iframe permission
// attribute, or an assignment through `.sandbox`, `.srcdoc` and the like.
// HTML files are checked too: the Page's index.html must hold no iframe.
//
// Used by scripts/check-csp-hashes.ts (the build gate, over
// packages/page/src) and the frame-policy guard hook (over one file's
// resulting content).

import ts from "typescript";
import { FRAME_REFERRER_POLICY, FRAME_SANDBOX, extraSandboxTokens } from "../../packages/frame/src/frame-policy.ts";

export interface SourceText {
  /** Shown in messages; also picks the parser (`.tsx`/`.jsx` read JSX, `.html` is scanned as markup). */
  readonly path: string;
  readonly text: string;
}

export interface IframeEmbed {
  readonly path: string;
  readonly line: number;
  /** The literal sandbox value, or undefined when it is missing or not a literal. */
  readonly sandbox: string | undefined;
  readonly referrerPolicy: string | undefined;
}

export interface EmbedScan {
  readonly embeds: readonly IframeEmbed[];
  readonly problems: readonly string[];
}

/** Attributes the embed may carry besides sandbox, referrerpolicy and src; none of them grants a permission. */
const HARMLESS_ATTRIBUTES = new Set(["title", "className", "class", "id", "style", "ref", "key", "hidden", "onLoad", "onload", "tabIndex", "tabindex"]);

/** iframe properties and attributes that grant or change permissions; never set them outside the literal embed. */
const PERMISSION_PROPERTIES = new Set(["sandbox", "srcdoc", "srcDoc", "allow", "credentialless", "allowFullscreen", "allowfullscreen", "allowPaymentRequest", "allowpaymentrequest", "csp", "referrerPolicy", "referrerpolicy"]);
/** The subset that is distinctive enough to flag as a property access anywhere in the Page. */
const PERMISSION_PROPERTY_ACCESSES = new Set(["sandbox", "srcdoc", "credentialless", "allowFullscreen", "allowPaymentRequest"]);

const CREATE_ELEMENT_NAMES = new Set(["createElement", "jsx", "jsxs", "jsxDEV"]);

interface Attribute {
  readonly name: string;
  /** The literal string value; undefined when the value is not a string literal. */
  readonly value: string | undefined;
}

export function scanIframeEmbeds(sources: readonly SourceText[]): EmbedScan {
  const embeds: IframeEmbed[] = [];
  const problems: string[] = [];
  for (const source of sources) {
    if (/\.html?$/i.test(source.path)) {
      scanHtml(source, problems);
      continue;
    }
    scanScript(source, embeds, problems);
  }
  return { embeds, problems };
}

function scanHtml(source: SourceText, problems: string[]): void {
  const lines = source.text.split("\n");
  lines.forEach((text, index) => {
    if (/<iframe[\s/>]/i.test(text)) problems.push(`${source.path}:${index + 1}: an <iframe> in HTML; embed the Locked_Frame only through packages/page/src/run/frame-host.ts`);
  });
}

function stringValue(expression: ts.Expression | undefined): string | undefined {
  if (expression === undefined) return undefined;
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return expression.text;
  if (ts.isParenthesizedExpression(expression)) return stringValue(expression.expression);
  return undefined;
}

function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  return undefined;
}

function scanScript(source: SourceText, embeds: IframeEmbed[], problems: string[]): void {
  const kind = /\.[jt]sx$/i.test(source.path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, true, kind);
  const where = (node: ts.Node): string => `${source.path}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`;
  const lineOf = (node: ts.Node): number => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;

  const check = (node: ts.Node, attributes: readonly Attribute[]): void => {
    const at = where(node);
    const byName = new Map<string, Attribute>();
    for (const attribute of attributes) {
      const key = attribute.name === "referrerpolicy" ? "referrerPolicy" : attribute.name;
      if (byName.has(key)) problems.push(`${at}: the iframe sets ${attribute.name} twice`);
      byName.set(key, attribute);
    }
    const sandbox = byName.get("sandbox");
    const referrer = byName.get("referrerPolicy");
    if (sandbox === undefined) problems.push(`${at}: the iframe has no sandbox attribute; it must be exactly sandbox="${FRAME_SANDBOX}" (R15.2)`);
    else if (sandbox.value === undefined) problems.push(`${at}: the iframe's sandbox value is not a string literal; write sandbox="${FRAME_SANDBOX}" (R15.2)`);
    else {
      for (const token of extraSandboxTokens(sandbox.value)) problems.push(`${at}: extra sandbox token "${token}" in the iframe; only "${FRAME_SANDBOX}" is allowed (R15.7)`);
      if (sandbox.value !== FRAME_SANDBOX && extraSandboxTokens(sandbox.value).length === 0) {
        problems.push(`${at}: the iframe's sandbox value must be exactly "${FRAME_SANDBOX}", found ${JSON.stringify(sandbox.value)}`);
      }
    }
    if (referrer === undefined) problems.push(`${at}: the iframe has no referrerpolicy; it must be referrerpolicy="${FRAME_REFERRER_POLICY}" (R15.2)`);
    else if (referrer.value !== FRAME_REFERRER_POLICY) {
      problems.push(`${at}: the iframe's referrerpolicy must be the literal "${FRAME_REFERRER_POLICY}", found ${referrer.value === undefined ? "a non-literal value" : JSON.stringify(referrer.value)}`);
    }
    if (!byName.has("src")) problems.push(`${at}: the iframe has no src; it must point to the Locked_Frame path`);
    for (const attribute of attributes) {
      const name = attribute.name;
      if (name === "sandbox" || name === "referrerPolicy" || name === "referrerpolicy" || name === "src") continue;
      if (HARMLESS_ATTRIBUTES.has(name) || name.startsWith("aria-") || name.startsWith("data-")) continue;
      problems.push(`${at}: the iframe has the attribute "${name}"; the Locked_Frame embed carries only sandbox, referrerpolicy and src (R15.2, R15.6)`);
    }
    embeds.push({ path: source.path, line: lineOf(node), sandbox: sandbox?.value, referrerPolicy: referrer?.value });
  };

  const jsxAttributes = (node: ts.JsxOpeningLikeElement): Attribute[] | undefined => {
    const attributes: Attribute[] = [];
    for (const property of node.attributes.properties) {
      if (ts.isJsxSpreadAttribute(property)) {
        problems.push(`${where(property)}: a spread on the iframe; write each attribute out so the check can read it`);
        return undefined;
      }
      const name = ts.isIdentifier(property.name) ? property.name.text : `${property.name.namespace.text}:${property.name.name.text}`;
      const initializer = property.initializer;
      let value: string | undefined;
      if (initializer !== undefined && ts.isStringLiteral(initializer)) value = initializer.text;
      else if (initializer !== undefined && ts.isJsxExpression(initializer)) value = stringValue(initializer.expression);
      attributes.push({ name, value });
    }
    return attributes;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(file);
      if (tag.toLowerCase() === "iframe") {
        const attributes = jsxAttributes(node);
        if (attributes !== undefined) check(node, attributes);
      } else {
        for (const property of node.attributes.properties) {
          if (ts.isJsxAttribute(property) && ts.isIdentifier(property.name) && (property.name.text === "sandbox" || property.name.text.toLowerCase() === "srcdoc")) {
            problems.push(`${where(property)}: "${property.name.text}" on <${tag}>; only the Locked_Frame iframe may carry a sandbox`);
          }
        }
      }
    }

    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const calleeName = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      const [first, second] = node.arguments;
      const tag = stringValue(first);
      if (calleeName !== undefined && CREATE_ELEMENT_NAMES.has(calleeName) && tag?.toLowerCase() === "iframe") {
        if (second === undefined) {
          problems.push(`${where(node)}: an iframe created without props (document.createElement?); embed it with createElement("iframe", { sandbox: "${FRAME_SANDBOX}", ... }) so the check can read its attributes`);
        } else if (!ts.isObjectLiteralExpression(second)) {
          problems.push(`${where(node)}: the iframe's props are not an object literal; write them out so the check can read them`);
        } else {
          const attributes: Attribute[] = [];
          let readable = true;
          for (const property of second.properties) {
            if (ts.isPropertyAssignment(property) && propertyName(property.name) !== undefined) {
              attributes.push({ name: propertyName(property.name) ?? "", value: stringValue(property.initializer) });
            } else if (ts.isShorthandPropertyAssignment(property)) {
              attributes.push({ name: property.name.text, value: undefined });
            } else {
              problems.push(`${where(property)}: an iframe prop the check cannot read (spread, computed name or method); write each attribute out`);
              readable = false;
            }
          }
          if (readable) check(node, attributes);
        }
      }
      if (calleeName === "setAttribute" || calleeName === "setAttributeNS" || calleeName === "toggleAttribute") {
        const attribute = stringValue(calleeName === "setAttributeNS" ? second : first);
        if (attribute !== undefined && PERMISSION_PROPERTIES.has(attribute)) {
          problems.push(`${where(node)}: ${calleeName}("${attribute}", ...); iframe permissions are set only by the literal Locked_Frame embed`);
        }
      }
    }

    if (ts.isPropertyAccessExpression(node) && PERMISSION_PROPERTY_ACCESSES.has(node.name.text)) {
      problems.push(`${where(node)}: .${node.name.text} is accessed; iframe permissions are set only by the literal Locked_Frame embed`);
    }
    if (ts.isElementAccessExpression(node)) {
      const key = stringValue(node.argumentExpression);
      if (key !== undefined && PERMISSION_PROPERTY_ACCESSES.has(key)) {
        problems.push(`${where(node)}: ["${key}"] is accessed; iframe permissions are set only by the literal Locked_Frame embed`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}
