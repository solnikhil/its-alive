// The committed record of the chosen generation model: `config/model.json`.
//
// Checkpoint 7 (the Phase 0 model gate) picks one OpenRouter model id and
// writes it here; until then `modelId` is null. Tools that need "the model"
// outside the Worker read it from this file instead of an environment
// variable, because a Kiro hook has no `MODEL_ID` in its environment and a
// committed file keeps the choice reviewable in git. The Worker still takes
// its model from Server config (`MODEL_ID`, R13); that value is set from this
// file when the Worker is configured.
//
// Shape (anything else is refused, so a typo cannot silently mean "unset"):
//
//   { "$comment"?: string, "modelId": string | null }
//
// A string id must be non-empty, have no surrounding whitespace and contain
// no control characters. Whether the id is a model the Phase 0 CLI can price
// is checked by the CLI itself, which refuses unknown ids before any call.

import { readFileSync } from "node:fs";
import { isRecord } from "./file-hook.ts";

/** Repo-relative path of the model config file. */
export const MODEL_CONFIG_FROM_ROOT = "config/model.json";

export interface ModelConfig {
  /** The chosen OpenRouter model id, or null when none is chosen yet. */
  readonly modelId: string | null;
}

export class ModelConfigError extends Error {
  override readonly name = "ModelConfigError";
}

const ALLOWED_KEYS = new Set(["$comment", "modelId"]);

/** Parses the config text; `shownPath` names the file in errors. */
export function parseModelConfig(text: string, shownPath: string): ModelConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error: unknown) {
    throw new ModelConfigError(`${shownPath} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed)) throw new ModelConfigError(`${shownPath} is not a JSON object`);
  const unknown = Object.keys(parsed).filter((key) => !ALLOWED_KEYS.has(key));
  if (unknown.length > 0) throw new ModelConfigError(`${shownPath} has unknown keys: ${unknown.map((key) => JSON.stringify(key)).join(", ")}`);
  if (parsed.$comment !== undefined && typeof parsed.$comment !== "string") {
    throw new ModelConfigError(`${shownPath}: "$comment" must be a string`);
  }
  if (!("modelId" in parsed)) throw new ModelConfigError(`${shownPath} has no "modelId" (use null when no model is chosen)`);
  const { modelId } = parsed;
  if (modelId === null) return { modelId: null };
  if (typeof modelId !== "string") throw new ModelConfigError(`${shownPath}: "modelId" must be a string or null`);
  if (modelId === "" || modelId.trim() !== modelId) {
    throw new ModelConfigError(`${shownPath}: "modelId" must be non-empty with no surrounding whitespace`);
  }
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\u0000-\u001f\u007f]/.test(modelId)) throw new ModelConfigError(`${shownPath}: "modelId" contains a control character`);
  return { modelId };
}

/** Reads and parses the config file at `path`. */
export function readModelConfig(path: string, shownPath: string = MODEL_CONFIG_FROM_ROOT): ModelConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error: unknown) {
    const code = isRecord(error) && typeof error.code === "string" ? error.code : "unreadable";
    throw new ModelConfigError(`${shownPath} cannot be read (${code})`);
  }
  return parseModelConfig(text, shownPath);
}
