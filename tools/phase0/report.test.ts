// Task 6.8: report helpers. The full reports are checked end to end in cli.test.ts.

import { describe, expect, it } from "vitest";

import { median, modelSlug, reportFileName, resultsFileName } from "./report.ts";

describe("report helpers", () => {
  it("turns a model id into a safe file name", () => {
    expect(modelSlug("anthropic/claude-haiku-5.5")).toBe("anthropic__claude-haiku-5.5");
    expect(modelSlug("deepseek/deepseek-v4.1-flash-1017:free")).toBe("deepseek__deepseek-v4.1-flash-1017-free");
    expect(reportFileName("openai/gpt-oss-120b")).toBe("report-openai__gpt-oss-120b.md");
    expect(resultsFileName("openai/gpt-oss-120b")).toBe("results-openai__gpt-oss-120b.json");
  });

  it("takes the median of odd and even counts, and null of none", () => {
    expect(median([])).toBeNull();
    expect(median([5])).toBe(5);
    expect(median([9, 1, 5])).toBe(5);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});
