// D1 inspection helpers for `*.runtime.test.ts` files. They talk to the
// local D1 binding directly (not through Db), so seeding and inspection never
// count against a request's Budget or the writes_day counter under test.

/** The application tables of the schema, in migrations/ order. */
export const APP_TABLES = [
  "runs",
  "input_records",
  "generation_text",
  "images",
  "bundles",
  "tombstones",
  "fossils",
  "quota_day",
  "writes_day",
  "reports",
  "host_last_request",
] as const;

/** Every table in the database except SQLite's and D1's own. */
export async function tableNames(d1: D1Database): Promise<string[]> {
  const { results } = await d1
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY name")
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

/** Deletes every row of every application table, so each test starts empty. */
export async function clearTables(d1: D1Database): Promise<void> {
  await d1.batch(APP_TABLES.map((table) => d1.prepare(`DELETE FROM ${table}`)));
}

/** Every (table, column) whose text form contains `needle` in any row, across the whole database. */
export async function columnsContaining(d1: D1Database, needle: string): Promise<{ table: string; column: string }[]> {
  const hits: { table: string; column: string }[] = [];
  for (const table of await tableNames(d1)) {
    const { results: columns } = await d1.prepare(`SELECT name FROM pragma_table_info(?1)`).bind(table).all<{ name: string }>();
    for (const { name: column } of columns) {
      const row = await d1
        .prepare(`SELECT count(*) AS n FROM "${table}" WHERE instr(CAST("${column}" AS TEXT), ?1) > 0`)
        .bind(needle)
        .first<{ n: number }>();
      if ((row?.n ?? 0) > 0) hits.push({ table, column });
    }
  }
  return hits;
}

/** Sets today's writes_day count (UTC) directly. */
export async function setWritesToday(d1: D1Database, count: number, now = Date.now()): Promise<void> {
  const day = new Date(now).toISOString().slice(0, 10);
  await d1
    .prepare("INSERT INTO writes_day (utc_day, count) VALUES (?1, ?2) ON CONFLICT (utc_day) DO UPDATE SET count = ?2")
    .bind(day, count)
    .run();
}

export async function writesOn(d1: D1Database, day: string): Promise<number | null> {
  const row = await d1.prepare("SELECT count FROM writes_day WHERE utc_day = ?1").bind(day).first<{ count: number }>();
  return row?.count ?? null;
}
