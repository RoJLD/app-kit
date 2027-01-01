// An app that changes place (../src/alone/place.ts): a real server and a real SQLite file here, and Cloudflare played by a
// folder of SQLite files that speaks wrangler's commands. The same with Cloudflare's own runtime and a real Linux:
// trial/place.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNTS_MIGRATION } from "../src/accounts/index.ts";
import { execFile, type Exec } from "../src/ai/node.ts";
import { doorPort } from "../src/alone/certificate.ts";
import { readConfig } from "../src/alone/config.ts";
import { copiesOf } from "../src/alone/copies.ts";
import { contentOfFile, differences, dumpStore, STATEMENT_MAX, storeFromSql } from "../src/alone/dump.ts";
import { runAlone } from "../src/alone/index.ts";
import { readPlace } from "../src/alone/place.ts";
import { HUB_FOLDER } from "../src/hub/folder.ts";
import { OPENING_MIGRATION } from "../src/opening/index.ts";
import { migrate, openSqlite, settled } from "../src/store/sqlite-node.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 }); // real servers, started and stopped several times
const AT = "https://garden.example.org";
const SERVER = `
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("data/app.db");
if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'notes'").get()) process.exit(4);
if (db.prepare("SELECT 1 FROM notes WHERE text = 'poison'").get()) process.exit(5);
createServer((q, r) => r.end(JSON.stringify({ ok: true, app: "garden" }))).listen(Number(process.argv.at(-1)), "127.0.0.1");
`;

let work: string, root: string, port: number, lines: string[], shown: string[], calls: string[], fail: string | null, served: string | null;
const bases = () => join(work, "cloudflare");
const run = (...argv: string[]) => runAlone(root, [...argv, "--port", String(port)], { exec, say: (l) => lines.push(l), show: (u) => shown.push(u), waitMs: 8000, addressWaitMs: 0 });
const says = () => lines.join("\n");
const cfg = () => readConfig(root);
const sql = <T>(file: string, text: string): T[] =>
  settled(() => {
    const db = new DatabaseSync(file);
    try {
      return db.prepare(text).all() as T[];
    } finally {
      db.close();
    }
  });
const notes = (file = cfg().store) => sql<{ text: string }>(file, "SELECT text FROM notes ORDER BY id").map((n) => n.text);
const opening = (file: string) => sql<{ level: string; origin: string }>(file, "SELECT level, origin FROM opening").map((o) => `${o.level} ${o.origin}`)[0];
const add = (text: string, file = cfg().store) => sql(file, `INSERT INTO notes (text) VALUES ('${text}') RETURNING id`);

/** wrangler, over a folder of SQLite files: one a database, `serving` the one the published app reads. */
const exec: Exec = async (command, args, o) => {
  if (command === "tailscale" && served !== null) {
    if (args.at(-1) === "off") served = "{}";
    return { code: 0, out: served, err: "" };
  }
  if (!args.includes("dlx")) return execFile(command, args, o);
  const a = args.slice(args.indexOf("dlx") + 2);
  calls.push(a.join(" "));
  const ok = (out = "") => ({ code: 0, out, err: "" });
  if (fail && calls.at(-1)!.includes(fail)) return { code: 1, out: "", err: "not today", timedOut: false };
  const listed = () => readdirSync(bases()).filter((f) => f.endsWith(".db")).map((f) => ({ name: f.slice(0, -3), uuid: `id-${f.slice(0, -3)}` }));
  if (a[1] === "create") { new DatabaseSync(join(bases(), `${a[2]}.db`)).close(); return ok(); }
  if (a[1] === "list") return ok(`a banner\n${JSON.stringify(listed())}`);
  const said = JSON.parse(readFileSync(join(o.cwd!, "wrangler.json"), "utf8")) as { d1_databases: { database_id: string }[] };
  const id = said.d1_databases[0]!.database_id;
  const file = join(bases(), a.includes("--local") ? "local.db" : `${id.slice(3)}.db`);
  if (a[0] === "deploy") { writeFileSync(join(bases(), "serving"), id); return ok(); }
  if (a.includes("--command")) return ok(`a banner\n${JSON.stringify([{ results: sql(file, a[a.indexOf("--command") + 1]!), success: true }])}`);
  if (a[1] === "execute") { const db = new DatabaseSync(file, { enableForeignKeyConstraints: false }); db.exec(readFileSync(join(o.cwd!, "run.sql"), "utf8")); db.close(); return ok(); }
  if (a[1] === "export") { writeFileSync(join(o.cwd!, "export.sql"), dumpStore(file)); return ok(); }
  return ok();
};
const serving = () => join(bases(), `${readFileSync(join(bases(), "serving"), "utf8").slice(3)}.db`);

const brain = process.env.BRAIN_HOME;
beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "place-"));
  process.env.BRAIN_HOME = join(work, "brain-home"); // where the copies go
  root = join(work, "garden");
  [lines, shown, calls, fail, served] = [[], [], [], null, null];
  port = await new Promise((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); }); });
  mkdirSync(bases(), { recursive: true });
  for (const d of ["dist", "data", "migrations", "src", "web", "tools", "vendor/hub-web-kit/src/client"]) mkdirSync(join(root, d), { recursive: true });
  for (const [f, text] of Object.entries({
    "package.json": '{ "type": "module" }', "dist/server.js": SERVER, "src/worker.ts": "", "web/index.html": "<!doctype html>", "tools/app.mjs": "",
    "kit.json": JSON.stringify({ app: "garden", alone: { port, store: "data/app.db" } }),
    "migrations/0001_accounts.sql": `${ACCOUNTS_MIGRATION}\n${OPENING_MIGRATION}`,
    "migrations/0002_notes.sql": "CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL);",
  })) writeFileSync(join(root, f), text);
  const db = openSqlite(cfg().store);
  migrate(db, join(root, "migrations"));
  db.close();
  add("tomatoes");
});
afterEach(async () => {
  await runAlone(root, ["stop", "--port", String(port)], { exec: execFile, say: () => {} });
  if (brain === undefined) delete process.env.BRAIN_HOME;
  else process.env.BRAIN_HOME = brain;
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("restore", () => {
  it("plans, then puts a copy back, the data from before kept, and starts the app again", async () => {
    await run("copy");
    const copy = join(cfg().copies, copiesOf(cfg())[0]!);
    add("weeds");
    await run("open", "--no-window");
    expect(await run("restore", copy)).toBe(0);
    expect(says()).toMatch(/is whole: .*notes 1/);
    expect(notes()).toEqual(["tomatoes", "weeds"]);
    expect(await run("restore", copy, "--apply")).toBe(0);
    expect(notes()).toEqual(["tomatoes"]);
    const aside = /the data from before: (.*\.db)/.exec(says())![1]!;
    expect(notes(aside)).toEqual(["tomatoes", "weeds"]);
    expect((await fetch(`http://127.0.0.1:${port}/`)).ok).toBe(true);
  });

  it("goes back when the app does not start on the copy", async () => {
    await run("copy");
    const copy = join(cfg().copies, copiesOf(cfg())[0]!);
    add("poison", copy);
    add("weeds");
    expect(await run("restore", copy, "--apply")).toBe(1);
    expect(says()).toContain("the data from before is back");
    expect(notes()).toEqual(["tomatoes", "weeds"]);
  });

  it("takes the place of a damaged store, which is kept", async () => {
    await run("copy");
    writeFileSync(cfg().store, "not a database, but long enough to be read as one".repeat(100));
    expect(await run("restore", "--apply")).toBe(0);
    expect(notes()).toEqual(["tomatoes"]);
    expect(says()).toContain("is damaged; kept as it is in");
  });

  it("never opens an address by itself, and keeps the one that is open", async () => {
    await run("copy");
    const before = copiesOf(cfg())[0]!;
    await run("access", "private", "--at", AT, "--name", "Alice", "--apply");
    await run("copy");
    const opened = copiesOf(cfg())[0]!;
    expect(await run("restore", opened, "--apply")).toBe(0);
    expect(opening(cfg().store)).toBe(`private ${AT}`);
    expect(await run("restore", before, "--apply")).toBe(0); // no account in it: today's owner stays
    expect(opening(cfg().store)).toBe(`private ${AT}`);
    expect(sql(cfg().store, "SELECT id FROM users")).toMatchObject([{ id: "local" }]);
    await run("access", "me", "--apply");
    expect(await run("restore", opened, "--apply")).toBe(0);
    expect(opening(cfg().store)).toMatch(/^me/);
  });

  it("refuses what is not a copy of this app, or comes from a newer version", async () => {
    expect(await run("restore")).toBe(2);
    expect(await run("restore", "nowhere.db")).toBe(2);
    writeFileSync(join(work, "x.db"), "hello");
    expect(await run("restore", join(work, "x.db"), "--apply")).toBe(2);
    await run("copy");
    const copy = join(cfg().copies, copiesOf(cfg())[0]!);
    sql(copy, "INSERT INTO _migrations VALUES ('0009_later.sql', '2027') RETURNING name");
    expect(await run("restore", copy, "--apply")).toBe(2);
    expect(says()).toContain("0009_later.sql");
  });
});

describe("Cloudflare", () => {
  const go = () => run("place", "cloudflare", "--at", AT, "--name", "Alice", "--apply");

  it("says the choices, and what the move would do, with nothing sent", async () => {
    await run("place");
    expect(says()).toMatch(/lives on this computer[\s\S]*cloudflare[\s\S]*server/);
    expect(await run("place", "cloudflare", "--at", AT, "--name", "Alice")).toBe(0);
    expect(says()).toContain("wrangler login");
    expect(calls).toEqual([]);
    expect(readPlace(cfg()).place).toBe("here");
  });

  it("rehearses without an account and leaves the app here as it is", async () => {
    await run("open", "--no-window");
    expect(await run("place", "cloudflare", "--at", AT, "--name", "Alice", "--rehearse")).toBe(0);
    expect(calls.every((c) => c.includes("--local"))).toBe(true);
    expect(opening(join(bases(), "local.db"))).toBe(`internet ${AT}`);
    expect(opening(cfg().store)).toBeUndefined();
    expect((await fetch(`http://127.0.0.1:${port}/`)).ok).toBe(true);
    expect(readdirSync(join(root, "data", "place"))).toEqual(["rehearsal"]);
  });

  it("moves there, opens there, copies from there and comes back, one set of data at a time", async () => {
    await run("open", "--no-window");
    expect(await go()).toBe(0);
    expect(notes(serving())).toEqual(["tomatoes"]);
    expect(sql(serving(), "SELECT name FROM d1_migrations")).toHaveLength(2);
    expect(says()).toMatch(/#key=\S+/);
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
    lines.length = 0;
    await run("open");
    expect(shown.at(-1)).toBe(`${AT}/`);
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
    for (const c of [["access", "me"], ["place", "server", "--at", AT], ["place", "network", "--at", AT], ["place", "cloudflare", "--at", "https://other.example.org"], ["place", "cloudflare", "--rehearse"]]) expect(await run(...c)).toBe(2);
    await run("status");
    expect(says()).toContain(`lives on Cloudflare, at ${AT}`);

    add("written there", serving());
    await run("copy");
    expect(notes(join(cfg().copies, copiesOf(cfg())[0]!))).toEqual(["tomatoes", "written there"]);
    lines.length = 0;
    await run("place", "key");
    expect(says()).toContain(`${AT}/#key=`);
    expect(await run("place", "here", "--apply")).toBe(0);
    expect(notes()).toEqual(["tomatoes", "written there"]);
    expect(opening(cfg().store)).toMatch(/^me/);
    expect(opening(serving())).toMatch(/^me/); // the address answers nobody
    expect(readPlace(cfg())).toEqual({ place: "here" });
    expect(await run("place", "here")).toBe(2);
  });

  it("restores into a new database and leaves the former one whole", async () => {
    await go();
    const former = serving();
    const copy = join(cfg().copies, copiesOf(cfg())[0]!);
    add("a mistake", former);
    await new Promise((r) => setTimeout(r, 1100)); // a database is named by the second
    expect(await run("restore", copy)).toBe(0);
    expect(serving()).toBe(former);
    expect(await run("restore", copy, "--apply")).toBe(0);
    expect(serving()).not.toBe(former);
    expect(notes(serving())).toEqual(["tomatoes"]);
    expect(notes(former)).toEqual(["tomatoes", "a mistake"]);
    expect(opening(serving())).toBe(`internet ${AT}`);
  });

  it("sends a new version over the same data", async () => {
    await go();
    const at = serving();
    calls.length = 0;
    expect(await run("place", "cloudflare")).toBe(0);
    expect(calls).toEqual([]);
    expect(await run("place", "cloudflare", "--apply")).toBe(0);
    expect(calls.some((c) => c.startsWith("d1 migrations apply"))).toBe(true);
    expect(calls.at(-1)).toBe("deploy");
    expect(serving()).toBe(at);
  });

  it.each(["create", "execute", "export", "deploy"])("stays here when %s fails, with no copy of the data left aside", async (step) => {
    fail = step;
    expect(await go()).toBe(1);
    expect(says()).toContain("not today");
    expect(readPlace(cfg()).place).toBe("here");
    expect(existsSync(join(root, "data", "place", "seed.db"))).toBe(false);
    expect(await run("open", "--no-window")).toBe(0);
    expect(notes()).toEqual(["tomatoes"]);
  });

  it("opens the address again when its data could not be brought back", async () => {
    await go();
    fail = "export";
    expect(await run("place", "here", "--apply")).toBe(1);
    expect(opening(serving())).toBe(`internet ${AT}`);
    expect(readPlace(cfg()).place).toBe("cloudflare");
  });

  it("refuses an app whose data would not travel whole, or that asks nobody who they are", async () => {
    writeFileSync(join(root, "data", "photo.jpg"), "x");
    expect(await go()).toBe(2);
    expect(says()).toContain("photo.jpg");
    rmSync(join(root, "data", "photo.jpg"));
    rmSync(join(root, "src", "worker.ts"));
    expect(await go()).toBe(2);
    writeFileSync(join(root, "src", "worker.ts"), "");
    expect(await run("place", "cloudflare", "--at", "http://garden.example.org", "--name", "Alice", "--apply")).toBe(2);
    expect(await run("place", "cloudflare", "--at", AT, "--apply")).toBe(2); // whose account?
    sql(cfg().store, "DROP TABLE opening");
    expect(await go()).toBe(2);
    expect(says()).toContain("no sign-in");
    expect(await run("place", "moon")).toBe(2);
    expect(calls).toEqual([]);
  });
});

describe("who gets in, after a copy came back", () => {
  const person = (file: string, id: string) => {
    sql(file, `INSERT INTO users (id, display_name, created_at) VALUES ('${id}', '${id}', '2026') RETURNING id`);
    for (const k of ["phone", "lost"]) sql(file, `INSERT INTO credentials (id, user_id, public_key, created_at) VALUES ('${id}-${k}', '${id}', 'k', '2026') RETURNING id`);
    sql(file, `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES ('${id}-s', '${id}', '2026', '2099') RETURNING user_id`);
    sql(file, `INSERT INTO door_keys (key_hash, user_id, expires_at) VALUES ('${id}-d', '${id}', '2099') RETURNING user_id`);
  };
  const ids = (file: string, table: string, column: string) => sql<Record<string, string>>(file, `SELECT ${column} AS x FROM ${table} ORDER BY 1`).map((r) => r.x);
  const revoke = (file: string) => {
    sql(file, "DELETE FROM credentials WHERE id = 'bo-lost' RETURNING id");
    for (const t of ["door_keys", "auth_sessions", "credentials"]) sql(file, `DELETE FROM ${t} WHERE user_id = 'eve' RETURNING user_id`);
    sql(file, "DELETE FROM users WHERE id = 'eve' RETURNING id");
    person(file, "new");
  };
  const today = (file: string) => {
    expect(ids(file, "auth_sessions", "token_hash")).toEqual([]);
    expect(ids(file, "door_keys", "key_hash").filter((k) => k!.endsWith("-d"))).toEqual([]);
    expect(ids(file, "credentials", "id")).toEqual(["bo-phone", "new-lost", "new-phone"]);
    expect(ids(file, "users", "id")).toEqual(["bo", "local", "new"]);
  };

  it("is who gets in today: no session, key, passkey or person taken off since comes back", async () => {
    await run("access", "private", "--at", AT, "--name", "Alice", "--apply");
    person(cfg().store, "bo");
    person(cfg().store, "eve");
    await run("copy");
    const copy = join(cfg().copies, copiesOf(cfg())[0]!);
    revoke(cfg().store);
    add("weeds");
    expect(await run("restore", copy, "--apply")).toBe(0);
    expect(notes()).toEqual(["tomatoes"]);
    today(cfg().store);
    expect(opening(cfg().store)).toBe(`private ${AT}`);
  });

  it("the same on Cloudflare", async () => {
    await run("place", "cloudflare", "--at", AT, "--name", "Alice", "--apply");
    person(serving(), "bo");
    person(serving(), "eve");
    await run("copy");
    const copy = join(cfg().copies, copiesOf(cfg())[0]!);
    revoke(serving());
    await new Promise((r) => setTimeout(r, 1100));
    expect(await run("restore", copy, "--apply")).toBe(0);
    today(serving());
    expect(opening(serving())).toBe(`internet ${AT}`);
  });

  it("is who the copy names when nothing here can say it, and that is said; no session comes back", async () => {
    await run("access", "private", "--at", AT, "--name", "Alice", "--apply");
    person(cfg().store, "bo");
    await run("copy");
    const copy = join(cfg().copies, copiesOf(cfg())[0]!);
    rmSync(cfg().store);
    expect(await run("restore", copy, "--apply")).toBe(0);
    expect(ids(cfg().store, "credentials", "id")).toEqual(["bo-lost", "bo-phone"]);
    expect(ids(cfg().store, "auth_sessions", "token_hash")).toEqual([]);
    expect(says()).toContain("taken off since");
  });

  it("leaves out somebody erased, who does not come back with an older copy, even once the store is lost", async () => {
    await run("access", "private", "--at", AT, "--name", "Alice", "--apply");
    for (const who of ["bo", "cy"]) person(cfg().store, who);
    await run("copy");
    const old = join(cfg().copies, copiesOf(cfg())[0]!);
    sql(cfg().store, "DELETE FROM users WHERE id = 'bo'");
    await run("copy");
    expect(readFileSync(join(cfg().copies, "copies.json"), "utf8")).toContain('"bo"');
    rmSync(cfg().store);
    expect(await run("restore", old, "--apply")).toBe(0);
    expect(ids(cfg().store, "users", "id")).not.toContain("bo");
    expect(ids(cfg().store, "credentials", "id")).toEqual(["cy-lost", "cy-phone"]);
  });

  it("does not take for erased whoever came after the copy that was put back", async () => {
    await run("access", "private", "--at", AT, "--name", "Alice", "--apply");
    await run("copy");
    const before = join(cfg().copies, copiesOf(cfg())[0]!);
    person(cfg().store, "bo");
    await run("copy");
    const after = join(cfg().copies, copiesOf(cfg())[0]!);
    rmSync(cfg().store);
    await run("restore", before, "--apply");
    await run("copy");
    rmSync(cfg().store);
    await run("restore", after, "--apply");
    expect(ids(cfg().store, "users", "id")).toContain("bo");
  });
});

describe("coming back with a copy of one's own", () => {
  const there = async () => {
    await run("place", "cloudflare", "--at", AT, "--name", "Alice", "--apply");
    return join(cfg().copies, copiesOf(cfg())[0]!);
  };
  it("closes the address first, and keeps what was written there", async () => {
    const copy = await there();
    add("written there", serving());
    expect(await run("place", "here", "--from", copy, "--apply")).toBe(0);
    expect(opening(serving())).toMatch(/^me/);
    expect(notes()).toEqual(["tomatoes"]);
    expect(copiesOf(cfg()).map((c) => notes(join(cfg().copies, c)).join())).toContain("tomatoes,written there");
  });
  it("changes nothing when the address cannot be closed, unless the app is said to be gone", async () => {
    const copy = await there();
    fail = "execute";
    expect(await run("place", "here", "--from", copy, "--apply")).toBe(1);
    expect(readPlace(cfg()).place).toBe("cloudflare");
    expect(says()).not.toContain("closed, and its database");
    expect(await run("place", "here", "--from", copy, "--gone", "--apply")).toBe(0);
    expect(says()).not.toContain("closed, and its database");
  });
  it.each([true, false])("opens the address again when the copy is not taken (with --from: %s)", async (from) => {
    const copy = await there();
    writeFileSync(join(root, "dist", "server.js"), "process.exit(3)");
    expect(await run("place", "here", ...(from ? ["--from", copy] : []), "--apply")).toBe(1);
    expect(opening(serving())).toBe(`internet ${AT}`);
    expect(readPlace(cfg()).place).toBe("cloudflare");
  });
});

describe("an address its owner had closed", () => {
  const closed = async () => {
    await run("place", "cloudflare", "--at", AT, "--name", "Alice", "--apply");
    sql(serving(), "UPDATE opening SET level = 'me' RETURNING id");
    await new Promise((r) => setTimeout(r, 1100));
    return join(cfg().copies, copiesOf(cfg())[0]!);
  };
  it("stays closed after a restore, one that fails too", async () => {
    const copy = await closed(), former = serving();
    fail = "deploy";
    expect(await run("restore", copy, "--apply")).toBe(1);
    expect(opening(former)).toMatch(/^me/);
    fail = null;
    await new Promise((r) => setTimeout(r, 1100));
    expect(await run("restore", copy, "--apply")).toBe(0);
    expect(serving()).not.toBe(former);
    expect(opening(serving())).toMatch(/^me/);
    expect(says()).toContain("was closed, and still is");
  });
  it("stays closed when the app could not come back", async () => {
    await closed();
    writeFileSync(join(root, "dist", "server.js"), "process.exit(3)");
    expect(await run("place", "here", "--apply")).toBe(1);
    expect(opening(serving())).toMatch(/^me/);
  });
});

describe("a publication that fails", () => {
  it("leaves nobody at an address the app never moved to", async () => {
    fail = "deploy";
    expect(await run("place", "cloudflare", "--at", AT, "--name", "Alice", "--apply")).toBe(1);
    const made = readdirSync(bases()).find((f) => f.startsWith("garden-"))!;
    expect(opening(join(bases(), made))).toMatch(/^me/);
    expect(says()).toContain(made.slice(0, -3));
  });
  it("leaves the address on its former database, which the next command still speaks to", async () => {
    await run("place", "cloudflare", "--at", AT, "--name", "Alice", "--apply");
    const former = serving(), copy = join(cfg().copies, copiesOf(cfg())[0]!);
    await new Promise((r) => setTimeout(r, 1100));
    fail = "deploy";
    expect(await run("restore", copy, "--apply")).toBe(1);
    fail = null;
    expect(opening(former)).toBe(`internet ${AT}`);
    add("after", former);
    await run("copy");
    expect(notes(join(cfg().copies, copiesOf(cfg())[0]!))).toEqual(["tomatoes", "after"]);
  });
});

describe("an address", () => {
  it.each(["https://$(id).example.org", "https://a`id`.example.org", "https://a;id.example.org", "https://a'b.example.org", 'https://a"b.example.org', "https://a&b.example.org", "https://-a.example.org", "https://a_b.example.org", "https://a..example.org", "https://garden.example.org:0x1"])("that is no DNS name is refused: %s", async (at) => {
    for (const where of ["server", "cloudflare", "network"]) expect(await run("place", where, "--at", at, "--name", "Alice", "--apply")).toBe(2);
    expect(readPlace(cfg()).place).toBe("here");
  });
});

describe("a server", () => {
  it("prepares the folder to carry, closes the app here, and takes a copy back", async () => {
    expect(await run("place", "server", "--at", AT, "--name", "Alice")).toBe(0);
    expect(existsSync(join(root, "data", "place", "garden-server"))).toBe(false);
    expect(await run("place", "server", "--at", AT, "--name", "Alice", "--apply")).toBe(0);
    const folder = join(root, "data", "place", "garden-server");
    expect(opening(join(folder, "app.db"))).toBe(`internet ${AT}`);
    const script = readFileSync(join(folder, "install.sh"), "utf8");
    expect(script).toContain(`APP='garden'\nORIGIN='${AT}'\nSTORE='app.db'\n`);
    expect(script).not.toMatch(/\r|undefined|\[object/);
    expect(script).toContain('*:/snap/*|*/bin/snap) FROM="snap\'s"');
    // The folders of an app installed by an earlier version: its code is replaced there, its data found there.
    expect(script).toContain(`CODE=/opt/${HUB_FOLDER}/$APP\nDATA=/var/lib/${HUB_FOLDER}/$APP\n`);
    expect(script).toContain(`install -d -m 755 /opt/${HUB_FOLDER} /var/lib/${HUB_FOLDER}\n`);
    for (const unit of ["garden.service", "garden-copy.service"]) {
      const said = readFileSync(join(folder, unit), "utf8");
      for (const line of [`WorkingDirectory=/opt/${HUB_FOLDER}/garden`, `HUB_APP_COPIES=/var/lib/${HUB_FOLDER}/garden/backups`, `ReadWritePaths=/var/lib/${HUB_FOLDER}/garden`]) expect(said).toContain(line);
    }
    expect(readFileSync(join(folder, "Caddyfile"), "utf8")).toContain(`garden.example.org {\n\treverse_proxy 127.0.0.1:${port}`);
    await run("open", "--no-window");
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
    for (const c of [["copy"], ["restore"], ["place", "key"], ["place", "here"], ["place", "cloudflare", "--at", AT], ["link", "--hub", work]]) expect(await run(...c)).toBe(2);

    expect(await run("place", "server", "--apply")).toBe(0); // the next version, without the data
    expect(existsSync(join(folder, "app.db"))).toBe(false);
    const back = join(work, "from-the-server.db");
    cpSync(join(cfg().copies, copiesOf(cfg())[0]!), back);
    add("written there", back);
    expect(await run("place", "here", "--from", back)).toBe(0);
    expect(notes()).toEqual(["tomatoes"]);
    expect(await run("place", "here", "--from", back, "--apply")).toBe(0);
    expect(notes()).toEqual(["tomatoes", "written there"]);
    expect(readPlace(cfg()).place).toBe("here");
  });

  it("says that nothing vouches for who gets in, when the copy brought back holds passkeys", async () => {
    await run("place", "server", "--at", AT, "--name", "Alice", "--apply");
    const back = join(work, "from-the-server.db");
    cpSync(join(cfg().copies, copiesOf(cfg())[0]!), back);
    sql(back, "INSERT INTO users (id, display_name, created_at) VALUES ('bo', 'Bo', '2026') RETURNING id");
    sql(back, "INSERT INTO credentials (id, user_id, public_key, created_at) VALUES ('phone', 'bo', 'k', '2026') RETURNING id");
    expect(await run("place", "here", "--from", back, "--apply")).toBe(0);
    expect(says()).toContain("taken off since");
  });
});

describe("the network", () => {
  it("gives back the address Tailscale carried here when the app leaves, not before", async () => {
    const here = (served = JSON.stringify({ TCP: { [port]: { TCPForward: `127.0.0.1:${doorPort(port)}`, ProxyProtocol: 1 } } }));
    await run("place", "server", "--at", AT, "--name", "Alice");
    expect(served).toBe(here);
    expect(await run("place", "server", "--at", AT, "--name", "Alice", "--apply")).toBe(0);
    expect(served).toBe("{}");
  });

  it("opens the app where it is", async () => {
    expect(await run("place", "network", "--at", AT, "--name", "Alice", "--apply")).toBe(0);
    expect(opening(cfg().store)).toBe(`private ${AT}`);
    expect(readPlace(cfg()).place).toBe("here");
    expect(await run("place", "network", "--at", AT, "--rehearse")).toBe(2);
  });
});

describe("a store as SQL", () => {
  const file = () => join(work, "all.db");
  const made = (text: string) => { const db = new DatabaseSync(file()); db.exec(text); db.close(); return file(); };
  const roundTrip = (from: string) => { writeFileSync(join(work, "d.sql"), dumpStore(from)); storeFromSql(join(work, "d.sql"), join(work, "back.db")); return join(work, "back.db"); };

  it("comes back the same: bytes, accents, links in any order, computed columns, triggers, next numbers", () => {
    const from = made(`CREATE TABLE child (id INTEGER PRIMARY KEY AUTOINCREMENT, p TEXT REFERENCES parent (id), r REAL, b BLOB, g TEXT AS (p || 'x'));
      CREATE TABLE parent (id TEXT PRIMARY KEY, "an odd ""name" TEXT);
      CREATE TABLE plain (k TEXT PRIMARY KEY, v) WITHOUT ROWID;
      CREATE TABLE log (t TEXT);
      CREATE INDEX child_p ON child (p);
      CREATE VIEW parents AS SELECT * FROM parent;
      INSERT INTO parent VALUES ('p1', 'l''été ;' || char(13, 10) || '-- 🌱 COMMIT;');
      INSERT INTO child (p, r, b) VALUES ('p1', 0.1 + 0.2, x'0001ff'), (NULL, 1e300, NULL);
      INSERT INTO plain VALUES ('one', 1.0);
      DELETE FROM child WHERE id = 2;
      CREATE TRIGGER t AFTER INSERT ON child BEGIN INSERT INTO log VALUES ('a;b'); END;
      CREATE TABLE _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
      INSERT INTO _migrations VALUES ('0001.sql', '2026');`);
    const back = roundTrip(from);
    expect(differences(contentOfFile(from), contentOfFile(back))).toEqual([]);
    expect(sql(back, "SELECT name FROM _migrations")).toHaveLength(1);
    expect(sql(back, "INSERT INTO child (p) VALUES ('p1') RETURNING id")).toMatchObject([{ id: 3 }]);
  });

  it("sees what two stores do not share", () => {
    const from = made("CREATE TABLE a (x); INSERT INTO a VALUES (1), (2);");
    const back = roundTrip(from);
    sql(back, "UPDATE a SET x = '2' WHERE x = 2 RETURNING x");
    expect(differences(contentOfFile(from), contentOfFile(back))).toEqual(["a"]);
  });

  it("refuses what Cloudflare would lose", () => {
    expect(() => dumpStore(made("CREATE TABLE a (x); INSERT INTO a VALUES (9007199254740993);"))).toThrow("would round this number");
    rmSync(file());
    expect(() => dumpStore(made(`CREATE TABLE a (x); INSERT INTO a VALUES (zeroblob(${STATEMENT_MAX / 2}));`))).toThrow("larger than Cloudflare takes");
    rmSync(file());
    expect(() => dumpStore(made("CREATE VIRTUAL TABLE a USING fts5 (x);"))).toThrow("search index");
  });

  it("refuses an export that is not a whole store", () => {
    writeFileSync(join(work, "d.sql"), "CREATE TABLE p (id INTEGER PRIMARY KEY); CREATE TABLE c (p INTEGER REFERENCES p (id)); INSERT INTO c VALUES (3);");
    expect(() => storeFromSql(join(work, "d.sql"), join(work, "back.db"))).toThrow("not a whole store");
    expect(existsSync(join(work, "back.db"))).toBe(false);
  });
});
