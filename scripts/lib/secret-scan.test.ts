import { describe, expect, it } from "vitest";
import { findOpenRouterKeys, isSecretFilePath } from "./secret-scan.ts";

// Built at runtime so no key-shaped literal sits in the source tree.
const prefix = ["sk", "or", ""].join("-");
const fakeKey = `${prefix}v1-${"ab12".repeat(16)}`;

describe("findOpenRouterKeys", () => {
  it("finds a key and reports its 1-based line and column", () => {
    const matches = findOpenRouterKeys(`first line\nconst k = "${fakeKey}";\n`);
    expect(matches).toEqual([
      { line: 2, column: 12, redacted: `${prefix}… (${fakeKey.length} chars)` },
    ]);
  });

  it("finds every key, including ones in minified single-line bundles", () => {
    const bundle = `var a="${fakeKey}",b=1;var c='${fakeKey}'`;
    expect(findOpenRouterKeys(bundle)).toHaveLength(2);
  });

  it("catches keys without a version tag", () => {
    expect(findOpenRouterKeys(`${prefix}${"Z".repeat(40)}`)).toHaveLength(1);
  });

  it("ignores the bare prefix and short fragments such as documentation", () => {
    expect(findOpenRouterKeys(`keys start with "${prefix}" and ${prefix}v1-abc`)).toEqual([]);
  });

  it("never includes the key body in the redacted form", () => {
    const [match] = findOpenRouterKeys(fakeKey);
    expect(match?.redacted).not.toContain(fakeKey.slice(prefix.length));
  });
});

describe("isSecretFilePath", () => {
  it.each([".env", ".env.local", "sub/dir/.env.production", ".dev.vars", "packages/worker/.dev.vars.staging"])(
    "treats %s as a secret file",
    (path) => {
      expect(isSecretFilePath(path)).toBe(true);
    },
  );

  it.each(["env.ts", "src/envelope.ts", "docs/dev-vars.md", "README.md"])(
    "treats %s as an ordinary file",
    (path) => {
      expect(isSecretFilePath(path)).toBe(false);
    },
  );
});
