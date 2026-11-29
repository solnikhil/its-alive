// Upstream politeness constants shared by every component that calls a
// public API: the Fetcher and Media_Proxy in the Worker, and the
// Resurrect_Script and api-morgue MCP server in tools/ (R4, R7.1, R10.2).
// One definition so all senders identify themselves the same way.

/**
 * Where an upstream API maintainer can reach the project (R4.1).
 *
 * The project's GitHub repository (created at checkpoint task 8). It is
 * private until the user makes it public for judging; the URL is stable, so
 * it becomes reachable for maintainers at that point with no code change.
 * Every sender picks it up from here.
 */
export const CONTACT_URL = "https://github.com/solnikhil/its-alive";

/**
 * The User-Agent header sent with every upstream request (R4.1): a product
 * token, then a comment naming IT'S ALIVE! and giving the contact URL.
 */
export const UPSTREAM_USER_AGENT = `its-alive/0.1 (IT'S ALIVE! Kiroween 2026; +${CONTACT_URL})`;

/** Every upstream request is abandoned after this long, body included (R7.1, R10.2, R12.1). */
export const UPSTREAM_TIMEOUT_MS = 4000;

/** Minimum gap between two requests to the same upstream host (R4.2). */
export const UPSTREAM_HOST_SPACING_MS = 1000;
