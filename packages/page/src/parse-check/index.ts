// The Page's Parse_Check (R18.3, OD-1) is the shared one, so the Phase 0
// harness and the Page judge Creature_Code identically. It is imported from
// the `@its-alive/shared/parse-check` subpath, not the package root, so acorn
// is bundled only where Creature_Code is parsed (the Page and the Phase 0
// harness), never into the Worker.
export {
  CLOCK_OR_RANDOM_GLOBALS,
  FORBIDDEN_GLOBALS,
  PARSE_ECMA_VERSION,
  PARSE_OPTIONS,
  PARSE_RULES,
  PARSE_WARNING_RULES,
  describeParseFailure,
  parseCheck,
} from "@its-alive/shared/parse-check";
export type {
  ParseCheckFailure,
  ParseCheckResult,
  ParseCheckSuccess,
  ParseIssue,
  ParseRule,
  ParseWarning,
  ParseWarningRule,
} from "@its-alive/shared/parse-check";
