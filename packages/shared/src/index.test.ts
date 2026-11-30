import { describe, expect, it } from "vitest";
import * as shared from "./index.ts";

// The check that parse-check and acorn stay out of this entry's module graph
// lives in scripts/shared-entry.test.ts: it reads files, and this package is
// typechecked without Node types.
describe("@its-alive/shared root entry", () => {
  it("re-exports the modules shared by the Page, the Worker and the tools", () => {
    for (const name of [
      "BLOCK_RULES",
      "checkBlocks",
      "createBlockCheckContext",
      "scorePair",
      "explainPairScore",
      "pairScoreTerms",
      "StreamSplitter",
      "splitGenerationText",
      "formatGenerationText",
      "validateCatalog",
      "trimSample",
      "checkExecutions",
      "decideVerdict",
      "VerdictInputError",
      "FAULT_KINDS",
      "API_ERRORS",
      "API_ERROR_CODES",
      "isApiErrorCode",
      "extractGeneration",
      "completeGenerationText",
    ]) {
      expect(shared, name).toHaveProperty(name);
    }
  });
});
