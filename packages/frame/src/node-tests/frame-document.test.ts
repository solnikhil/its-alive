// The Locked_Frame document template and reader (task 13.1, R15.1, R15.3).

import { describe, expect, it } from "vitest";
import { FrameDocumentError, readFrameDocument, renderFrameDocument } from "../frame-document.ts";

const PARTS = { script: 'parent.postMessage("ready", "*");\n', style: "body { margin: 0 }\n" };
const DOCUMENT = renderFrameDocument(PARTS);

function problemsOf(html: string): readonly string[] {
  try {
    readFrameDocument(html);
  } catch (error: unknown) {
    if (error instanceof FrameDocumentError) return error.problems;
    throw error;
  }
  return [];
}

describe("renderFrameDocument", () => {
  it("writes one inline stylesheet in the head and one inline script at the end of the body", () => {
    expect(DOCUMENT).toBe(
      [
        "<!doctype html>",
        '<html lang="en">',
        "<head>",
        '<meta charset="utf-8">',
        "<title>IT'S ALIVE! Locked_Frame</title>",
        `<style>${PARTS.style}</style>`,
        "</head>",
        "<body>",
        `<script>${PARTS.script}</script>`,
        "</body>",
        "</html>",
        "",
      ].join("\n"),
    );
  });

  it("reads back to exactly the script and stylesheet it was given", () => {
    expect(readFrameDocument(DOCUMENT)).toEqual(PARTS);
  });

  it("refuses script or style text the HTML parser would cut short", () => {
    expect(() => renderFrameDocument({ script: 'x = "</SCRIPT>";', style: "" })).toThrow(/contains <\/script/);
    expect(() => renderFrameDocument({ script: "x = '<!--';", style: "" })).toThrow(/contains <!--/);
    expect(() => renderFrameDocument({ script: "x = '<script';", style: "" })).toThrow(/contains <script/);
    expect(() => renderFrameDocument({ script: "", style: "a{} </style>" })).toThrow(/contains <\/style/);
  });
});

describe("readFrameDocument", () => {
  it("rejects a second script or stylesheet, or none", () => {
    expect(problemsOf(DOCUMENT.replace("</body>", "<script>2</script></body>"))).toEqual(["expected exactly one <script> element, found 2"]);
    expect(problemsOf(DOCUMENT.replace(/<style>[\s\S]*<\/style>/, ""))).toEqual(["expected exactly one <style> element, found 0"]);
  });

  it("rejects an external script and attributes on the inline elements", () => {
    expect(problemsOf(DOCUMENT.replace("<script>", '<script src="https://evil.test/x.js">'))).toContain(
      '<script> must have no attributes, found "src="https://evil.test/x.js""',
    );
    expect(problemsOf(DOCUMENT.replace("<style>", '<style media="all">'))).toContain('<style> must have no attributes, found "media="all""');
  });

  it("rejects anything that loads a resource or carries inline code outside the two elements", () => {
    const with_ = (markup: string): readonly string[] => problemsOf(DOCUMENT.replace("<body>", `<body>${markup}`));
    expect(with_('<link rel="stylesheet" href="/x.css">')).toEqual([
      "the document contains a <link> element",
      'the document has a "href" attribute in <link rel="stylesheet" href="/x.css">',
    ]);
    expect(with_('<img src="data:,">')).toContain("the document contains a <img> element");
    expect(with_('<div onclick="x()">')).toEqual(['the document has a "onclick" attribute in <div onclick="x()">']);
    expect(with_('<div style="color:red">')).toEqual(['the document has a "style" attribute in <div style="color:red">']);
    expect(problemsOf(DOCUMENT.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="default-src *">`))).toEqual([
      "the document contains <meta http-equiv>; the Frame_Policy must come from the response header",
    ]);
  });

  it("rejects an unclosed script", () => {
    expect(problemsOf(DOCUMENT.replace("</script>", ""))).toContain("<script> is not closed");
  });
});
