// The only way a Node tool obtains the OpenRouter key.
//
// The key reaches the process environment through `node --env-file=.env`
// in an npm script. Tools never open `.env` themselves, and this module never
// puts the key's value into an error message, log line or return value other
// than the one returned to the caller.

export const OPENROUTER_KEY_ENV = "OPENROUTER_API_KEY";

export class MissingOpenRouterKeyError extends Error {
  constructor() {
    super(
      `${OPENROUTER_KEY_ENV} is not set. Start this tool through its npm script, ` +
        "which runs it as `node --env-file=.env ...`.",
    );
    this.name = "MissingOpenRouterKeyError";
  }
}

export function requireOpenRouterKey(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const value = env[OPENROUTER_KEY_ENV];
  if (value === undefined || value.trim() === "") {
    throw new MissingOpenRouterKeyError();
  }
  return value.trim();
}
