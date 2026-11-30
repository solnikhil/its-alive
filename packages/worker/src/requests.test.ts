import { ALIVE_CHECK_NUMBERS, CATALOG, CATALOG_IDS, ERROR_TYPES, STAGES, errorTypeNamesCheck, isErrorTypeOfStage } from "@its-alive/shared";
import { describe, expect, it } from "vitest";
import { ApiError } from "./http.ts";
import {
  CATALOG_ID_PATTERN,
  RUN_ID_PATTERN,
  newRunId,
  parseGenerateRequest,
  parseMediaRequest,
  parsePageRequest,
  parsePublishRequest,
  parseReportRequest,
  parseRunRequest,
} from "./requests.ts";

function failure(run: () => unknown): ApiError {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("expected an ApiError");
}

const [first, second] = CATALOG;
if (first === undefined || second === undefined) throw new Error("the Catalog needs two entries");

describe("parseRunRequest (R9.1-R9.3, R11.2)", () => {
  it("returns the two Catalog entries", () => {
    const run = parseRunRequest({ a: first.id, b: second.id });
    expect(run.a).toBe(first);
    expect(run.b).toBe(second);
    expect(Object.keys(run)).toEqual(["a", "b"]);
  });

  it("accepts every Catalog id, Live_Card or Dead_Card, in either slot", () => {
    for (const id of CATALOG_IDS) {
      expect(CATALOG_ID_PATTERN.test(id), id).toBe(true);
      const other = id === first.id ? second.id : first.id;
      expect(parseRunRequest({ a: id, b: other }).a.id).toBe(id);
      expect(parseRunRequest({ a: other, b: id }).b.id).toBe(id);
    }
  });

  it("rejects an unknown id with unknown-id naming the id and its field (R9.2)", () => {
    expect(failure(() => parseRunRequest({ a: "geocities", b: first.id }))).toMatchObject({
      code: "unknown-id",
      detail: { field: "a", id: "geocities" },
    });
    expect(failure(() => parseRunRequest({ a: first.id, b: "myspace-api" }))).toMatchObject({
      code: "unknown-id",
      detail: { field: "b", id: "myspace-api" },
    });
  });

  it("rejects the same id twice with same-id (R9.3)", () => {
    expect(failure(() => parseRunRequest({ a: first.id, b: first.id })).code).toBe("same-id");
  });

  it("refuses ids that are not Catalog-id shaped before any lookup, without echoing them", () => {
    for (const bad of ["USGS", "a--b", "-a", "a b", "https://evil.test/", "x".repeat(65), "", 7, null, ["usgs-earthquakes"]]) {
      const error = failure(() => parseRunRequest({ a: bad, b: first.id }));
      expect(error.code, JSON.stringify(bad)).toBe("invalid-request");
      expect(error.detail.field).toBe("a");
      expect(error.detail.id).toBeUndefined();
    }
  });

  it("ignores any URL, host or path in the body (R11.2)", () => {
    const run = parseRunRequest({
      a: first.id,
      b: second.id,
      url: "https://evil.test/",
      host: "evil.test",
      path: "/etc/passwd",
      a_url: "https://evil.test/a",
    });
    expect(Object.keys(run)).toEqual(["a", "b"]);
    expect(JSON.stringify(run)).not.toContain("evil.test");
  });

  it("passes a bot-check token through when present", () => {
    expect(parseRunRequest({ a: first.id, b: second.id, botToken: "token" }).botToken).toBe("token");
    expect(failure(() => parseRunRequest({ a: first.id, b: second.id, botToken: "x".repeat(2049) })).detail.field).toBe("botToken");
  });

  it("rejects missing ids and non-object bodies", () => {
    expect(failure(() => parseRunRequest({ a: first.id })).detail).toEqual({ field: "b", reason: "is required" });
    expect(failure(() => parseRunRequest([first.id, second.id])).code).toBe("invalid-request");
  });
});

describe("parseGenerateRequest", () => {
  const repair = { kind: "check", check: 3, errorText: "check 3 failed: the creature ignored sample B" };

  it("accepts a Run id and Attempt 0, 1 or 2 only", () => {
    expect(parseGenerateRequest({ runId: "0123abcd", attempt: 0 })).toEqual({ runId: "0123abcd", attempt: 0 });
    expect(parseGenerateRequest({ runId: "0123abcd", attempt: 2, repair })).toEqual({ runId: "0123abcd", attempt: 2, repair });
    for (const attempt of [-1, 3, 1.5, "1", null]) {
      expect(failure(() => parseGenerateRequest({ runId: "r1", attempt })).detail.field).toBe("attempt");
    }
    for (const runId of ["", "a/b", "a.b", "x".repeat(65), 12]) {
      expect(failure(() => parseGenerateRequest({ runId, attempt: 0 })).detail.field).toBe("runId");
    }
  });

  it("requires the failure report on a repair and refuses it on a first generation (R22.2)", () => {
    expect(failure(() => parseGenerateRequest({ runId: "r1", attempt: 1 })).detail).toEqual({ field: "repair", reason: "is required when attempt is 1 or 2" });
    expect(failure(() => parseGenerateRequest({ runId: "r1", attempt: 0, repair })).detail).toEqual({ field: "repair", reason: "must be absent when attempt is 0" });
  });

  it("takes the failed check from the fixed lists and the error text as sent, never any code", () => {
    expect(parseGenerateRequest({ runId: "r1", attempt: 1, repair: { kind: "format", errorText: "", previousCode: "evil()" } })).toEqual({
      runId: "r1",
      attempt: 1,
      repair: { kind: "format", errorText: "" },
    });
    expect(parseGenerateRequest({ runId: "r1", attempt: 1, repair: { kind: "parse", errorText: "Unexpected token (3:4)" } })).toMatchObject({ repair: { kind: "parse" } });
    for (const check of [1, 2, 3, 4, 5, 6]) {
      expect(parseGenerateRequest({ runId: "r1", attempt: 2, repair: { kind: "check", check, errorText: "x" } })).toMatchObject({ repair: { check } });
    }
  });

  it("rejects an unknown kind, a missing or extra check number and an over-long or non-string error text", () => {
    const field = (body: unknown): string | undefined => failure(() => parseGenerateRequest(body)).detail.field;
    expect(field({ runId: "r1", attempt: 1, repair: { kind: "fetch", errorText: "x" } })).toBe("repair.kind");
    expect(field({ runId: "r1", attempt: 1, repair: { kind: "check", errorText: "x" } })).toBe("repair.check");
    expect(field({ runId: "r1", attempt: 1, repair: { kind: "check", check: 7, errorText: "x" } })).toBe("repair.check");
    expect(field({ runId: "r1", attempt: 1, repair: { kind: "parse", check: 2, errorText: "x" } })).toBe("repair.check");
    expect(field({ runId: "r1", attempt: 1, repair: { kind: "parse", errorText: "x".repeat(8_001) } })).toBe("repair.errorText");
    expect(field({ runId: "r1", attempt: 1, repair: { kind: "parse", errorText: 5 } })).toBe("repair.errorText");
    expect(field({ runId: "r1", attempt: 1, repair: { kind: "parse" } })).toBe("repair.errorText");
    expect(field({ runId: "r1", attempt: 1, repair: "parse" })).toBe("repair");
  });
});

describe("newRunId (R9.1)", () => {
  it("is 32 lowercase hex characters, accepted by the Run id check, and different each time", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => newRunId()));
    expect(ids.size).toBe(1000);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{32}$/);
      expect(RUN_ID_PATTERN.test(id)).toBe(true);
    }
  });
});

describe("parseMediaRequest", () => {
  it("reads runId and url from the query string", () => {
    const url = new URL(`https://lab.test/api/media?runId=r1&url=${encodeURIComponent("https://images.dog.ceo/breeds/a.jpg")}`);
    expect(parseMediaRequest(url)).toEqual({ runId: "r1", url: "https://images.dog.ceo/breeds/a.jpg" });
  });

  it("requires both and refuses a non-http URL", () => {
    expect(failure(() => parseMediaRequest(new URL("https://lab.test/api/media?runId=r1"))).detail.field).toBe("url");
    expect(failure(() => parseMediaRequest(new URL("https://lab.test/api/media?url=https://x.test/a"))).detail.field).toBe("runId");
    expect(failure(() => parseMediaRequest(new URL("https://lab.test/api/media?runId=r1&url=file:///etc/passwd"))).detail.field).toBe("url");
  });
});

describe("parsePublishRequest (R25.4)", () => {
  const expectedResult = [[{ kind: "title", text: "Hi" }]];

  it("accepts an ALIVE claim with the expected Result and nothing else", () => {
    const publish = parsePublishRequest({
      runId: "r1",
      attempt: 1,
      state: "alive",
      expectedResult,
      creatureCode: "async function setup() {}",
      name: "Browser-chosen name",
    });
    expect(publish).toEqual({ runId: "r1", attempt: 1, state: "alive", expectedResult });
  });

  it("requires the expected Result for ALIVE and refuses failure fields with it", () => {
    expect(failure(() => parsePublishRequest({ runId: "r1", attempt: 0, state: "alive" })).detail.field).toBe("expectedResult");
    for (const extra of [{ stage: "check" }, { check: 3 }, { errorType: "thrown" }]) {
      const error = failure(() => parsePublishRequest({ runId: "r1", attempt: 0, state: "alive", expectedResult, ...extra }));
      expect(error.detail.field).toBe(Object.keys(extra)[0]);
    }
    expect(failure(() => parsePublishRequest({ runId: "r1", attempt: 0, state: "alive", expectedResult: {} })).detail.field).toBe(
      "expectedResult",
    );
  });

  it("accepts a burial with a Stage and an error type paired as STAGE_ERROR_TYPES allows, from the fixed lists only", () => {
    for (const stage of STAGES) {
      for (const errorType of ERROR_TYPES) {
        const body = { runId: "r1", attempt: 2, state: "buried", stage, errorType };
        if (!isErrorTypeOfStage(stage, errorType)) {
          expect(failure(() => parsePublishRequest(body)).detail).toEqual({ field: "errorType", reason: `is not a failure of stage "${stage}"` });
        } else if (errorTypeNamesCheck(stage, errorType)) {
          for (const check of ALIVE_CHECK_NUMBERS) {
            expect(parsePublishRequest({ ...body, check })).toEqual({ ...body, check });
          }
          expect(failure(() => parsePublishRequest(body)).detail.field).toBe("check");
        } else {
          expect(parsePublishRequest(body)).toEqual(body);
          expect(failure(() => parsePublishRequest({ ...body, check: 2 })).detail.field).toBe("check");
        }
      }
    }
    expect(parsePublishRequest({ runId: "r1", attempt: 0, state: "buried", stage: "fetch", errorType: "fetch-failed" })).toEqual({
      runId: "r1",
      attempt: 0,
      state: "buried",
      stage: "fetch",
      errorType: "fetch-failed",
    });
    expect(failure(() => parsePublishRequest({ runId: "r1", attempt: 0, state: "buried", errorType: "fetch-failed" })).detail.field).toBe("stage");
    expect(failure(() => parsePublishRequest({ runId: "r1", attempt: 0, state: "buried", stage: "fetch" })).detail.field).toBe("errorType");
    expect(failure(() => parsePublishRequest({ runId: "r1", attempt: 0, state: "buried", stage: "lunch", errorType: "fetch-failed" })).detail.field).toBe("stage");
    expect(
      failure(() => parsePublishRequest({ runId: "r1", attempt: 0, state: "buried", stage: "check", check: 7, errorType: "check-failed" })).detail.field,
    ).toBe("check");
    expect(
      failure(() => parsePublishRequest({ runId: "r1", attempt: 0, state: "buried", stage: "run", errorType: "my own words" })).detail.field,
    ).toBe("errorType");
  });

  it("does not read an expected Result or free text from a burial", () => {
    const publish = parsePublishRequest({
      runId: "r1",
      attempt: 0,
      state: "buried",
      stage: "fetch",
      errorType: "fetch-failed",
      expectedResult,
      fetchErrorText: "browser-written error text",
    });
    expect(publish).toEqual({ runId: "r1", attempt: 0, state: "buried", stage: "fetch", errorType: "fetch-failed" });
  });

  it("refuses an unknown final state", () => {
    expect(failure(() => parsePublishRequest({ runId: "r1", attempt: 0, state: "undead" })).detail.field).toBe("state");
  });
});

describe("parseReportRequest (R39.2)", () => {
  it("accepts a creature id and a reason from the fixed list", () => {
    expect(parseReportRequest({ creatureId: "c1", reason: "broken" })).toEqual({ creatureId: "c1", reason: "broken" });
    expect(failure(() => parseReportRequest({ creatureId: "c1", reason: "I hate it" })).detail.field).toBe("reason");
  });
});

describe("parsePageRequest", () => {
  it("defaults to page 1 and accepts 1 to 10,000", () => {
    expect(parsePageRequest(new URL("https://lab.test/api/gallery"))).toEqual({ page: 1 });
    expect(parsePageRequest(new URL("https://lab.test/api/gallery?page=7"))).toEqual({ page: 7 });
    for (const page of ["0", "10001", "-1", "abc", ""]) {
      expect(failure(() => parsePageRequest(new URL(`https://lab.test/api/gallery?page=${page}`))).detail.field).toBe("page");
    }
  });
});
