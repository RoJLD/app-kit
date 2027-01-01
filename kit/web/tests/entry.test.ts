// Who gets in after a copy came back (../src/alone/entry.ts): the groups, the links and the notifications. The passkeys,
// through the real commands, are in place.test.ts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACCESS_MIGRATION, createAccess } from "../src/access/index.ts";
import { ACCOUNTS_MIGRATION, INVITATIONS_MIGRATION } from "../src/accounts/index.ts";
import { asToday } from "../src/alone/entry.ts";
import { ALERTS_MIGRATION } from "../src/alerts/index.ts";
import { PUSH_MIGRATION } from "../src/push/index.ts";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";

const SCHEMA = [ACCOUNTS_MIGRATION, INVITATIONS_MIGRATION, ACCESS_MIGRATION, PUSH_MIGRATION, ALERTS_MIGRATION, "CREATE TABLE plays (author TEXT REFERENCES users (id), member TEXT REFERENCES memberships (id) ON DELETE SET NULL, title TEXT);"].join("\n");
let work: string;
beforeEach(() => { work = mkdtempSync(join(tmpdir(), "entry-")); });
afterEach(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

/** A store with what `lines` write; answers its file. */
function store(name: string, ...lines: string[]): string {
  const db = openSqlite(join(work, name));
  db.exec([SCHEMA, ...lines].join("\n"));
  db.close();
  return join(work, name);
}
function all(file: string, sql: string): string[] {
  const db = openSqlite(file);
  try {
    return db.prepare(sql).all().map((r) => Object.values(r).join(" "));
  } finally {
    db.close();
  }
}
const user = (id: string) => `INSERT INTO users VALUES ('${id}', '${id}', '2026');`;
const member = (id: string, space: string, who: string | null, role = "member") => `INSERT INTO memberships (id, space, user_id, role, name, created_at) VALUES ('${id}', '${space}', ${who ? `'${who}'` : "NULL"}, '${role}', '${id}', '2026');`;
const link = (id: string, space: string, withdrawn: string | null = null) => `INSERT INTO links (id, space, kind, token_hash, opens, created_at, withdrawn_at) VALUES ('${id}', '${space}', 'sharing', 'h-${id}', 'x', '2026', ${withdrawn ? `'${withdrawn}'` : "NULL"});`;
const MEMBERS = "SELECT id, coalesce(user_id, '-') AS u, role FROM memberships ORDER BY id";

describe("who gets in after a copy came back", () => {
  it("is as today in each group: a role, an account and a member taken off stay off, and what people wrote comes back", () => {
    const copy = store("copy.db", ...["ann", "bo", "eve"].map(user),
      member("a", "troupe", "ann", "organiser"), member("b", "troupe", "bo", "organiser"), member("e", "troupe", "eve"), member("l", "troupe", "bo-old"),
      "INSERT INTO plays VALUES ('eve', 'e', 'Written by Eve'), ('ann', 'a', 'Written by Ann');");
    const today = store("today.db", ...["ann", "bo", "new"].map(user),
      member("a", "troupe", "ann", "organiser"), member("b", "troupe", "bo"), member("l", "troupe", null), member("n", "troupe", "new"));
    expect(asToday(copy, today)).toBe(true);
    expect(all(copy, MEMBERS)).toEqual(["a ann organiser", "b bo member", "l - member", "n new member"]);
    expect(all(copy, "SELECT title FROM plays ORDER BY 1")).toEqual(["Written by Ann", "Written by Eve"]);
    // The app still names Eve, so the name stays; there is no way in behind it.
    expect(all(copy, "SELECT id FROM users ORDER BY 1")).toEqual(["ann", "bo", "eve", "new"]);
  });

  it("brings back no invitation that served since", () => {
    const invitation = (id: string) => `INSERT INTO invitations VALUES ('${id}', '${id}', NULL, '2026', '2099', NULL);`;
    const copy = store("copy.db", user("ann"), invitation("served"), invitation("waiting"));
    asToday(copy, store("today.db", user("ann"), invitation("waiting"), invitation("new")));
    expect(all(copy, "SELECT label FROM invitations ORDER BY 1")).toEqual(["new", "waiting"]);
    asToday(copy, null); // nobody can say which served
    expect(all(copy, "SELECT label FROM invitations")).toEqual([]);
    // The same under its other name, beside an app's own table of invitations, which is left alone.
    const both = (name: string, ...codes: string[]) => store(name, "DROP TABLE invitations; CREATE TABLE invitations (id TEXT); INSERT INTO invitations VALUES ('household');",
      INVITATIONS_MIGRATION.replaceAll(/invitations(?=_user| \()/g, "sign_up_codes"), ...codes.map((c) => invitation(c).replace("invitations", "sign_up_codes")));
    const own = both("own.db", "served", "waiting");
    asToday(own, both("own-today.db", "waiting"));
    expect([all(own, "SELECT label FROM sign_up_codes"), all(own, "SELECT id FROM invitations")]).toEqual([["waiting"], ["household"]]);
  });

  it("leaves out who was erased, with no way in where the app still names them", () => {
    const copy = store("copy.db", ...["ann", "bo", "eve"].map(user), member("e", "troupe", "eve", "organiser"), "INSERT INTO plays VALUES ('eve', 'e', 'Written by Eve');",
      "INSERT INTO credentials (id, user_id, public_key, counter, created_at) VALUES ('eve-key', 'eve', 'k', 0, '2026');");
    expect(asToday(copy, null, ["bo", "eve"])).toBe(false);
    expect(all(copy, "SELECT id FROM users ORDER BY 1")).toEqual(["ann", "eve"]);
    expect(all(copy, "SELECT id FROM credentials")).toEqual([]);
    expect(all(copy, MEMBERS)).toEqual(["e - member"]);
  });

  it("takes two members who exchanged their accounts", () => {
    const copy = store("copy.db", ...["ann", "bo"].map(user), member("a", "troupe", "ann", "organiser"), member("b", "troupe", "bo"));
    const today = store("today.db", ...["ann", "bo"].map(user), member("a", "troupe", "bo"), member("b", "troupe", "ann", "organiser"));
    asToday(copy, today);
    expect(all(copy, MEMBERS)).toEqual(["a bo member", "b ann organiser"]);
  });

  it("brings back a group lost since, for the accounts that still are", () => {
    const copy = store("copy.db", ...["ann", "eve"].map(user), member("a", "troupe", "ann", "organiser"), member("e", "troupe", "eve"));
    asToday(copy, store("today.db", user("ann")));
    expect(all(copy, MEMBERS)).toEqual(["a ann organiser", "e - member"]);
  });

  it("opens no link that was withdrawn, or is no longer there, and keeps those given since", async () => {
    const copy = store("copy.db", user("ann"), member("a", "troupe", "ann", "organiser"), link("kept", "troupe"), link("withdrawn", "troupe"), link("gone", "troupe"));
    const today = store("today.db", user("ann"), member("a", "troupe", "ann", "organiser"), link("kept", "troupe"), link("withdrawn", "troupe", "2026-12-20"), link("since", "troupe"));
    asToday(copy, today);
    expect(all(copy, "SELECT id FROM links WHERE withdrawn_at IS NULL ORDER BY 1")).toEqual(["kept", "since"]);
    const db = openSqlite(copy);
    expect(await createAccess({ db: sqliteDb(db) }).open("anything")).toBeNull();
    db.close();
  });

  it("sends no notification to a device taken off since", () => {
    const device = (e: string) => `INSERT INTO push_subscriptions (endpoint, user, p256dh, auth, created_at) VALUES ('${e}', 'ann', 'p', 'a', '2026');`;
    const copy = store("copy.db", user("ann"), device("phone"), device("lost"), "INSERT INTO alert_ways (user, kind, address) VALUES ('ann', 'mail', 'old');");
    asToday(copy, store("today.db", user("ann"), device("phone")));
    expect(all(copy, "SELECT endpoint FROM push_subscriptions")).toEqual(["phone"]);
    expect(all(copy, "SELECT address FROM alert_ways")).toEqual([]);
  });

  it("leaves no session, whatever the app calls its table, and no table of its own that only shares the name", () => {
    const own = "CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT, expires_at TEXT NOT NULL); INSERT INTO sessions VALUES ('t', 'ann', '2026', '2099');";
    const copy = store("copy.db", user("ann"), own);
    asToday(copy, store("today.db", user("ann")));
    expect(all(copy, "SELECT token_hash FROM sessions")).toEqual([]);
    const rehearsals = store("play.db", user("ann"), "CREATE TABLE sessions (id TEXT, day TEXT, user_id TEXT); INSERT INTO sessions VALUES ('1', 'monday', 'ann');");
    asToday(rehearsals, store("today2.db", user("ann")));
    expect(all(rehearsals, "SELECT day FROM sessions")).toEqual(["monday"]);
  });

  it("nor in an app nobody signs in to, whose devices are its owner's alone", () => {
    const device = (e: string) => `INSERT INTO push_subscriptions (endpoint, user, p256dh, auth, created_at) VALUES ('${e}', 'local', 'p', 'a', '2026');`;
    const copy = store("copy.db", device("phone"), device("lost"), "INSERT INTO alert_ways (user, kind, address) VALUES ('local', 'mail', 'old');");
    expect(asToday(copy, store("today.db", device("phone")))).toBe(false);
    expect(all(copy, "SELECT endpoint FROM push_subscriptions")).toEqual(["phone"]);
    expect(all(copy, "SELECT address FROM alert_ways")).toEqual([]);
  });

  it("is the copy's when the app here knows nobody yet, and it says so", () => {
    const copy = store("copy.db", user("ann"), member("a", "troupe", "ann", "organiser"));
    expect(asToday(copy, store("today.db"))).toBe(false);
    expect(asToday(copy, null)).toBe(false);
    expect(all(copy, MEMBERS)).toEqual(["a ann organiser"]);
  });

  it("takes a copy from before the accounts, or before one of their columns", () => {
    const today = store("today.db", user("ann"), "INSERT INTO credentials (id, user_id, public_key, created_at) VALUES ('phone', 'ann', 'k', '2026');");
    const bare = openSqlite(join(work, "bare.db"));
    bare.exec("CREATE TABLE notes (text TEXT); INSERT INTO notes VALUES ('kept')");
    bare.close();
    asToday(join(work, "bare.db"), today);
    expect(all(join(work, "bare.db"), "SELECT text FROM notes")).toEqual(["kept"]);
    const older = store("older.db", "ALTER TABLE credentials DROP COLUMN last_used_at;");
    asToday(older, today);
    expect(all(older, "SELECT id FROM credentials")).toEqual(["phone"]);
  });
});
