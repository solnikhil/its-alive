// migrations/ against the design (task 10.2) in Node's built-in SQLite, the
// engine D1 runs on. The statements are split by the same readD1Migrations()
// the worker-runtime Vitest project uses to apply them to the local D1, and
// the result is compared column by column with the SQL block in design.md
// "D1 schema", so the two cannot drift apart.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { unstable_splitSqlQuery } from "wrangler";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = resolve(root, "migrations");

interface Column {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

/** Tables, their columns and the named indexes of `db`, in a comparable form. */
function describeSchema(db: DatabaseSync): { tables: Record<string, Column[]>; indexes: Record<string, { table: string; columns: string[] }> } {
  const tables: Record<string, Column[]> = {};
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[];
  for (const { name } of names) {
    tables[name] = (db.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`).all(name) as unknown as Column[]).map(
      (column) => ({ ...column }),
    );
  }
  const indexes: Record<string, { table: string; columns: string[] }> = {};
  const rows = db.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name").all() as {
    name: string;
    tbl_name: string;
  }[];
  for (const { name, tbl_name } of rows) {
    const columns = (db.prepare("SELECT name FROM pragma_index_info(?)").all(name) as { name: string }[]).map((column) => column.name);
    indexes[name] = { table: tbl_name, columns };
  }
  return { tables, indexes };
}

function designSchemaSql(): string {
  const design = readFileSync(resolve(root, ".kiro/specs/its-alive/design.md"), "utf8");
  const section = design.slice(design.indexOf("### D1 schema"));
  const start = section.indexOf("```sql\n");
  const end = section.indexOf("\n```", start + 1);
  if (start === -1 || end === -1) throw new Error('design.md "D1 schema" has no ```sql block');
  return section.slice(start + "```sql\n".length, end);
}

describe("migrations/", () => {
  it("holds the initial migration, numbered for wrangler d1 migrations apply", async () => {
    const migrations = await readD1Migrations(migrationsDir);
    expect(migrations.map((migration) => migration.name)).toEqual(["0001_init.sql"]);
  });

  it("applies cleanly to an empty SQLite database, statement by statement", async () => {
    const db = new DatabaseSync(":memory:");
    for (const migration of await readD1Migrations(migrationsDir)) {
      for (const query of migration.queries) db.exec(query);
    }
    const tables = Object.keys(describeSchema(db).tables);
    expect(tables).toContain("host_last_request");
    expect(tables).toHaveLength(11);
  });

  it("splits into the same statements under Wrangler's own SQL splitter", async () => {
    const [migration] = await readD1Migrations(migrationsDir);
    const text = readFileSync(resolve(migrationsDir, "0001_init.sql"), "utf8");
    expect(unstable_splitSqlQuery(text)).toHaveLength(migration?.queries.length ?? -1);
    expect(migration?.queries).toHaveLength(14); // 11 tables and 3 indexes
  });

  it("creates exactly the tables, columns, keys and indexes in design.md 'D1 schema'", async () => {
    const fromDesign = new DatabaseSync(":memory:");
    fromDesign.exec(designSchemaSql());
    const fromMigrations = new DatabaseSync(":memory:");
    for (const migration of await readD1Migrations(migrationsDir)) {
      for (const query of migration.queries) fromMigrations.exec(query);
    }
    expect(describeSchema(fromMigrations)).toEqual(describeSchema(fromDesign));
  });

  it("documents host_last_request in the design with the columns the Fetcher needs (task 10.2)", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(designSchemaSql());
    const columns = describeSchema(db).tables.host_last_request?.map((column) => [column.name, column.type, column.pk]);
    expect(columns).toEqual([
      ["host", "TEXT", 1],
      ["last_request_at", "INTEGER", 0],
      ["minute_window_start", "INTEGER", 0],
      ["minute_count", "INTEGER", 0],
    ]);
  });
});
