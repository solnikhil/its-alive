import { describe, expect, it } from "vitest";

import {
  ALIVE_CHECK_NAMES,
  ALIVE_CHECK_NUMBERS,
  ALIVE_CHECKS,
  BLOCK_KINDS,
  CREATURE_DECLARATIONS,
  CREATURE_NAMES,
  ERROR_TYPE_CAUSES,
  ERROR_TYPES,
  MARKER_LINES,
  MOODS,
  RESULT_BLOCK_KINDS,
  isAliveCheckNumber,
  isBlockKind,
  isErrorType,
  isMood,
  isReportReason,
  isStage,
} from "./creature-contract.ts";

describe("fixed lists agree with each other", () => {
  it("lists the four creature names in declaration order", () => {
    expect(CREATURE_DECLARATIONS.map((d) => d.name)).toEqual([...CREATURE_NAMES]);
  });

  it("makes setup the only async declaration (R19.4)", () => {
    expect(CREATURE_DECLARATIONS.filter((d) => d.async).map((d) => d.name)).toEqual(["setup"]);
  });

  it("defines Result_Block kinds as every kind except title and button", () => {
    expect([...RESULT_BLOCK_KINDS]).toEqual(BLOCK_KINDS.filter((k) => k !== "title" && k !== "button"));
  });

  it("numbers the six ALIVE checks 1 to 6 with matching names", () => {
    expect(ALIVE_CHECKS.map((c) => c.number)).toEqual([...ALIVE_CHECK_NUMBERS]);
    for (const check of ALIVE_CHECKS) expect(ALIVE_CHECK_NAMES[check.number]).toBe(check.name);
  });

  it("gives every error type a non-empty cause, using the required phrases verbatim", () => {
    expect(Object.keys(ERROR_TYPE_CAUSES).sort()).toEqual([...ERROR_TYPES].sort());
    for (const cause of Object.values(ERROR_TYPE_CAUSES)) expect(cause.length).toBeGreaterThan(0);
    expect(ERROR_TYPE_CAUSES["out-of-quota"]).toBe("out of quota");
    expect(ERROR_TYPE_CAUSES["ran-out-of-time"]).toBe("ran out of time");
    expect(ERROR_TYPE_CAUSES["lost-connection"]).toBe("lost connection to the lab");
  });

  it("orders the Marker_Lines REQUIREMENTS, DESIGN, CODE, END", () => {
    expect(MARKER_LINES).toEqual(["@@REQUIREMENTS@@", "@@DESIGN@@", "@@CODE@@", "@@END@@"]);
  });
});

describe("membership guards", () => {
  it("accept every listed value", () => {
    for (const mood of MOODS) expect(isMood(mood)).toBe(true);
    for (const kind of BLOCK_KINDS) expect(isBlockKind(kind)).toBe(true);
    for (const type of ERROR_TYPES) expect(isErrorType(type)).toBe(true);
  });

  it("reject values outside the list, other types and look-alikes", () => {
    const outsiders: unknown[] = ["Cute", "happy", "", " cute", null, undefined, 0, {}, ["cute"], "toString", "__proto__"];
    for (const value of outsiders) expect(isMood(value)).toBe(false);
    expect(isAliveCheckNumber(0)).toBe(false);
    expect(isAliveCheckNumber(7)).toBe(false);
    expect(isAliveCheckNumber("1")).toBe(false);
    expect(isStage("verdict")).toBe(false);
    expect(isReportReason("spam")).toBe(false);
  });
});
