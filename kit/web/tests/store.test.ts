import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { d1Db, type SqlDb } from "../src/store/db.ts";
import { migrate, NewerStoreError, openSqlite, settled, sqliteDb } from "../src/store/sqlite-node.ts";
import { fakeD1, memoryDb } from "../src/testing.ts";

/** A migrations folder with the files given, in a fresh temporary folder. */
function migrations(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "web-kit-mig-"));
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  return dir;
}

const SCHEMA = migrations({
  "0001_users.sql": "CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL);",
  "0002_notes.sql": "CREATE TABLE notes (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), body TEXT);",
  "README.md": "not a migration",
});

describe("the migrations runner", () => {
  it("applies the .sql files in name order, once, and records them", () => {
    const db = openSqlite(":memory:");
    expect(migrate(db, SCHEMA)).toEqual(["0001_users.sql", "0002_notes.sql"]);
    expect(migrate(db, SCHEMA)).toEqual([]);
    const rows = db.prepare("SELECT name FROM _migrations ORDER BY name").all() as { name: string }[];
    expect(rows.map((r) => r.name)).toEqual(["0001_users.sql", "0002_notes.sql"]);
  });

  it("applies only the new ones when a migration is added", () => {
    const dir = migrations({ "0001_a.sql": "CREATE TABLE a (x INTEGER);" });
    const db = openSqlite(":memory:");
    migrate(db, dir);
    writeFileSync(join(dir, "0002_b.sql"), "CREATE TABLE b (y INTEGER);");
    expect(migrate(db, dir)).toEqual(["0002_b.sql"]);
  });

  it("rolls a failing migration back whole and records nothing of it", () => {
    const dir = migrations({
      "0001_ok.sql": "CREATE TABLE ok (x INTEGER);",
      "0002_bad.sql": "CREATE TABLE half (x INTEGER); INSERT INTO nowhere VALUES (1);",
    });
    const db = openSqlite(":memory:");
    expect(() => migrate(db, dir)).toThrow();
    const names = (db.prepare("SELECT name FROM _migrations").all() as { name: string }[]).map((r) => r.name);
    expect(names).toEqual(["0001_ok.sql"]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'half'").get()).toBeUndefined();
  });

  it("refuses a store a newer version migrated, and changes nothing in it", () => {
    const db = openSqlite(":memory:");
    migrate(db, migrations({ "0001_a.sql": "CREATE TABLE a (x INTEGER);", "0003_c.sql": "CREATE TABLE c (x INTEGER);" }));
    const dir = migrations({ "0001_a.sql": "CREATE TABLE a (x INTEGER);", "0002_b.sql": "CREATE TABLE b (x INTEGER);" });
    expect(() => migrate(db, dir)).toThrow(NewerStoreError);
    expect(() => migrate(db, dir)).toThrow(/holds 0003_c\.sql, the app stops at 0002_b\.sql/);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'b'").get()).toBeUndefined();
    vi.stubEnv("HUB_NEWER_STORE", "accept");
    try {
      expect(migrate(db, dir)).toEqual(["0002_b.sql"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("opens a store that holds the former name of a migration renamed since", () => {
    const db = openSqlite(":memory:");
    migrate(db, migrations({ "0001_a.sql": "CREATE TABLE a (x INTEGER);", "0002_old.sql": "CREATE TABLE b (x INTEGER);" }));
    const dir = migrations({ "0001_a.sql": "SELECT 1;", "0003_new.sql": "CREATE TABLE IF NOT EXISTS b (x INTEGER);" });
    expect(migrate(db, dir)).toEqual(["0003_new.sql"]);
  });

  it("opens a file with foreign keys enforced", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "web-kit-db-")), "app.db");
    const raw = openSqlite(path);
    migrate(raw, SCHEMA);
    await expect(sqliteDb(raw).run("INSERT INTO notes (user_id, body) VALUES ('ghost', 'x')")).rejects.toThrow(/FOREIGN KEY/);
    raw.close();
  });
});

/** The same contract, run on both adapters. */
const adapters: [string, () => SqlDb][] = [
  ["SQLite", () => sqliteDb(memoryDb(SCHEMA))],
  ["D1", () => d1Db(fakeD1(memoryDb(SCHEMA)))],
];

describe.each(adapters)("the %s adapter", (_name, open) => {
  it("reads rows as plain objects, first or null, with positional parameters", async () => {
    const db = open();
    expect(await db.run("INSERT INTO users (id, name) VALUES (?, ?)", ["u1", "Alice"])).toEqual({ changes: 1 });
    await db.run("INSERT INTO users (id, name) VALUES (?, ?)", ["u2", "Bob"]);
    expect(await db.all("SELECT id, name FROM users ORDER BY id")).toEqual([
      { id: "u1", name: "Alice" },
      { id: "u2", name: "Bob" },
    ]);
    expect(await db.first("SELECT name FROM users WHERE id = ?", ["u2"])).toEqual({ name: "Bob" });
    expect(await db.first("SELECT name FROM users WHERE id = ?", ["nobody"])).toBeNull();
    expect(await db.all("SELECT 1 AS one")).toEqual([{ one: 1 }]);
    expect(await db.first("SELECT 1 AS one")).toEqual({ one: 1 });
    expect(await db.run("DELETE FROM users")).toEqual({ changes: 2 });
  });

  it("applies a batch whole and answers each write's changes", async () => {
    const db = open();
    const changes = await db.batch([
      { sql: "INSERT INTO users (id, name) VALUES (?, ?)", params: ["u1", "Alice"] },
      { sql: "INSERT INTO notes (user_id, body) VALUES (?, ?)", params: ["u1", "one"] },
      { sql: "UPDATE users SET name = 'Al'" },
    ]);
    expect(changes).toEqual([1, 1, 1]);
    expect(await db.first("SELECT name FROM users")).toEqual({ name: "Al" });
  });

  it("applies none of a batch when one write fails", async () => {
    const db = open();
    await db.run("INSERT INTO users (id, name) VALUES ('u1', 'Alice')");
    await expect(
      db.batch([
        { sql: "UPDATE users SET name = 'Changed' WHERE id = 'u1'" },
        { sql: "INSERT INTO users (id, name) VALUES ('u1', 'duplicate')" },
      ]),
    ).rejects.toThrow();
    expect(await db.first("SELECT name FROM users WHERE id = 'u1'")).toEqual({ name: "Alice" });
    // The database is usable after the rollback: no transaction left open.
    expect(await db.batch([{ sql: "UPDATE users SET name = 'Again'" }])).toEqual([1]);
  });

  it("does nothing for an empty batch", async () => {
    expect(await open().batch([])).toEqual([]);
  });
});

describe("a store Windows still holds", () => {
  const failing = (times: number, error: object) => {
    let left = times;
    return () => {
      if (left-- > 0) throw Object.assign(new Error("disk I/O error"), error);
      return "read";
    };
  };

  it("is asked for again until it is let go, a few seconds at most, and nowhere else", () => {
    expect(settled(failing(2, { errcode: 1546 }), 5000, "win32")).toBe("read");
    expect(settled(failing(1, { code: "EPERM" }), 5000, "win32")).toBe("read");
    expect(() => settled(failing(99, { errcode: 1546 }), 120, "win32")).toThrow("disk I/O");
    expect(() => settled(failing(1, { errcode: 26 }), 5000, "win32")).toThrow(); // damaged: at once
    expect(() => settled(failing(1, { errcode: 1546 }), 5000, "linux")).toThrow();
  });

  it.skipIf(process.platform !== "win32")("opens right after the program that held it is killed, its rows whole", { timeout: 120_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "web-kit-held-"));
    writeFileSync(join(dir, "holder.mjs"), `import { DatabaseSync } from "node:sqlite";
const d = new DatabaseSync(process.argv[2]);
d.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (n); INSERT INTO t VALUES (1)");
console.log("up");
setInterval(() => {}, 1000);`);
    for (let i = 0; i < 20; i++) {
      const store = join(dir, `${i}.db`);
      const held = spawn(process.execPath, [join(dir, "holder.mjs"), store], { stdio: ["ignore", "pipe", "ignore"] });
      await new Promise((ok) => held.stdout.once("data", ok));
      held.kill();
      const db = openSqlite(store);
      expect(db.prepare("SELECT n FROM t").all()).toHaveLength(1);
      db.close();
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  });
});

describe("the fake D1", () => {
  it("refuses an empty batch as D1 does, which the adapter never sends", async () => {
    await expect(fakeD1(memoryDb(SCHEMA)).batch([])).rejects.toThrow(/empty batch/);
  });
});
