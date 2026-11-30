import { describe, expect, it } from "vitest";
import { API_ERROR_CODES, API_ERRORS, isApiErrorCode } from "./api-errors.ts";

describe("API_ERRORS", () => {
  it("lists every code once, as kebab-case, in table order", () => {
    expect(API_ERROR_CODES).toEqual(Object.keys(API_ERRORS));
    expect(new Set(API_ERROR_CODES).size).toBe(API_ERROR_CODES.length);
    for (const code of API_ERROR_CODES) expect(code).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
  });

  it("gives every code an HTTP error status and a one-line message", () => {
    for (const code of API_ERROR_CODES) {
      const { status, message } = API_ERRORS[code];
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(status, code).toBeLessThan(600);
      expect(message, code).toMatch(/^[A-Z].*\.$/);
      expect(message, code).not.toContain("\n");
    }
  });

  it("uses the statuses the requirements fix", () => {
    expect(API_ERRORS["unknown-id"].status).toBe(400); // R9.2
    expect(API_ERRORS["same-id"].status).toBe(400); // R9.3
    expect(API_ERRORS["same-id"].message).toContain("two different cards"); // R9.3
    expect(API_ERRORS["media-forbidden"].status).toBe(403); // R12
    expect(API_ERRORS["no-generation-text"].status).toBe(409); // R25.5
    expect(API_ERRORS["invalid-result"].status).toBe(422); // R25.6
    expect(API_ERRORS["already-published"].status).toBe(409); // R25.8
    expect(API_ERRORS["quota-exceeded"].status).toBe(429); // R28.4
  });

  it("keeps the first shipped codes in their place and appends the generation codes after them", () => {
    expect(API_ERROR_CODES.slice(0, 20).at(-1)).toBe("internal-error");
    expect(API_ERROR_CODES.slice(20, 25)).toEqual(["run-closed", "inputs-missing", "attempt-already-made", "previous-attempt-unfinished", "generation-failed"]);
    for (const code of API_ERROR_CODES.slice(20, 24)) expect(API_ERRORS[code].status, code).toBe(409);
    expect(API_ERRORS["generation-failed"].status).toBe(502);
  });

  it("appends the publishing code after the generation codes", () => {
    expect(API_ERROR_CODES.slice(25)).toEqual(["claim-mismatch"]);
    expect(API_ERRORS["claim-mismatch"].status).toBe(409);
  });

  it("isApiErrorCode accepts exactly the listed codes", () => {
    for (const code of API_ERROR_CODES) expect(isApiErrorCode(code)).toBe(true);
    for (const value of ["", "NOT-FOUND", "not_found", "toString", "__proto__", 404, null, undefined]) {
      expect(isApiErrorCode(value)).toBe(false);
    }
  });
});
