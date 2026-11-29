// Pure helpers for finding OpenRouter keys in text, shared by check:secrets
// and its tests. Nothing here touches the filesystem.

import { basename } from "node:path";

// OpenRouter keys look like `sk-or-v1-<64 hex>`. The pattern is deliberately
// wider (any version tag, any key-safe characters, 20+ of them) so a future
// key format is still caught. The prefix is assembled at runtime so this file
// never contains a key-shaped literal of its own.
const KEY_PREFIX = ["sk", "or", ""].join("-");
const KEY_PATTERN_SOURCE = `${KEY_PREFIX}(?:v\\d+-)?[A-Za-z0-9_-]{20,}`;

export interface KeyMatch {
  /** 1-based line number of the match. */
  line: number;
  /** 1-based column of the first character of the match. */
  column: number;
  /** Redacted form safe to print: prefix plus length, never the key body. */
  redacted: string;
}

export function findOpenRouterKeys(text: string): KeyMatch[] {
  const pattern = new RegExp(KEY_PATTERN_SOURCE, "g");
  const matches: KeyMatch[] = [];
  const lineStarts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  }
  for (const match of text.matchAll(pattern)) {
    const offset = match.index;
    let line = 0;
    while (line + 1 < lineStarts.length && (lineStarts[line + 1] ?? Infinity) <= offset) {
      line += 1;
    }
    matches.push({
      line: line + 1,
      column: offset - (lineStarts[line] ?? 0) + 1,
      redacted: `${KEY_PREFIX}… (${match[0].length} chars)`,
    });
  }
  return matches;
}

/**
 * True for files that hold secrets by convention (`.env*`, `.dev.vars*`).
 * Callers must never open such a file; finding one staged is itself a failure.
 */
export function isSecretFilePath(path: string): boolean {
  const name = basename(path);
  return name.startsWith(".env") || name.startsWith(".dev.vars");
}
