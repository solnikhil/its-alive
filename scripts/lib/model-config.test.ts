import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MODEL_CONFIG_FROM_ROOT, ModelConfigError, parseModelConfig, readModelConfig } from "./model-config.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

describe("parseModelConfig", () => {
  it("accepts null and a model id, with an optional $comment", () => {
    expect(parseModelConfig('{"modelId": null}', "m.json")).toEqual({ modelId: null });
    expect(parseModelConfig('{"$comment": "why", "modelId": "vendor/model:free"}', "m.json")).toEqual({ modelId: "vendor/model:free" });
  });

  it.each([
    ["not JSON", "{"],
    ["an array", "[]"],
    ["no modelId", "{}"],
    ["a misspelt key", '{"modelID": "a"}'],
    ["a number id", '{"modelId": 3}'],
    ["an empty id", '{"modelId": ""}'],
    ["a padded id", '{"modelId": " a "}'],
    ["a control character", '{"modelId": "a\\nb"}'],
    ["a non-string $comment", '{"$comment": 1, "modelId": null}'],
  ])("refuses %s, naming the file", (_label, text) => {
    expect(() => parseModelConfig(text, "config/model.json")).toThrow(ModelConfigError);
    expect(() => parseModelConfig(text, "config/model.json")).toThrow("config/model.json");
  });
});

describe("the committed config/model.json", () => {
  it("parses", () => {
    const path = join(repoRoot, MODEL_CONFIG_FROM_ROOT);
    expect(() => parseModelConfig(readFileSync(path, "utf8"), MODEL_CONFIG_FROM_ROOT)).not.toThrow();
    expect(() => readModelConfig(join(repoRoot, "config/missing.json"))).toThrow("cannot be read (ENOENT)");
  });
});
