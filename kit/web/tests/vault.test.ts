// The vault (ADR-2026-12-25-kit-vault): sealed on the disk, opened by a phrase or the recovery key. The routes
// and the age package are real, over SQLite; only age's scrypt cost is lowered. Every phrase and record is invented.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import * as age from "age-encryption";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRecords } from "../src/client/records.js";
import { createVault as pageVault, VaultError } from "../src/client/vault.js";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";
import { createVault, drawPhrase, foldPhrase, openRecord, openText, phraseProblem, readSecret, sealRecord, VAULT_MIGRATION, type VaultOptions } from "../src/vault/index.ts";
import { main, newPhrase, rescue, terminalAsk } from "../src/vault/rescue.ts";
import { WORDS_FR } from "../src/vault/words-fr.ts";

const PHRASE = "girafe tunnel abricot vitesse mouton pluie";
const NEXT = "bateau orange piano cascade notaire velours";
const JSON_HEADERS = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
const recoveryKey = await age.generateX25519Identity();
const recovery = await age.identityToRecipient(recoveryKey);
const settle = (ms = 5) => new Promise((r) => setTimeout(r, ms));

const folders: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  folders.splice(0).forEach((f) => rmSync(f, { recursive: true, force: true }));
});
const folder = () => {
  const f = mkdtempSync(join(tmpdir(), "vault-"));
  folders.push(f);
  return f;
};

function setup(options: Partial<VaultOptions> = {}, db = new DatabaseSync(":memory:")) {
  db.exec(VAULT_MIGRATION);
  const clock = { t: Date.parse("2027-01-02T10:00:00Z") };
  const vault = createVault({ db: sqliteDb(db), age, lists: ["entries", "facts"], inbox: ["facts"], recovery, workFactor: 2, now: () => clock.t, ...options });
  const post = async (at: string, body: unknown, token?: string, headers: Record<string, string> = JSON_HEADERS) => {
    const res = await vault.routes.request(`/api/vault${at}`, { method: "POST", headers: { ...headers, ...(token ? { "x-vault": token } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };
  const get = async (at: string, token?: string) => {
    const res = await vault.routes.request(`/api/vault${at}`, { headers: token ? { "x-vault": token } : {} });
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };
  const put = (token: string, list: string, doc: any) => post("/records", { list, record: doc.id, doc }, token);
  return { db, clock, vault, post, get, put };
}

describe("the phrase", () => {
  it("opens whatever the capitals, accents, apostrophes and spaces", () => {
    expect(foldPhrase("  L’Été  à\tla-Mer ")).toBe("l ete a la mer");
    expect(foldPhrase("l'e\u0301te\u0301 a la mer")).toBe("l ete a la mer");
  });
  it("is refused when short or repeated, and drawn from 2,048 distinct words", () => {
    expect(phraseProblem("un deux trois")).toMatch(/cinq mots/);
    expect(phraseProblem("maison maison maison maison maison")).toMatch(/différents/);
    expect(phraseProblem("a b c d e")).toMatch(/vingt/);
    expect(new Set(WORDS_FR.map(foldPhrase)).size).toBe(2048);
    const drawn = drawPhrase();
    expect(drawn.split(" ")).toHaveLength(6);
    expect(drawPhrase()).not.toBe(drawn);
  });
});

describe("the format", () => {
  it("opens a record only where it was sealed, unchanged, with its key", () => {
    const key = Buffer.alloc(32, 7);
    const doc = { id: "a", text: "invented" };
    const sealed = sealRecord(key, "local", "entries", doc);
    expect(openRecord(key, "local", "entries", "a", sealed)).toEqual(doc);
    expect(sealRecord(key, "local", "entries", doc)).not.toBe(sealed);
    for (const [k, o, l, i] of [[Buffer.alloc(32, 8), "local", "entries", "a"], [key, "x", "entries", "a"], [key, "local", "facts", "a"], [key, "local", "entries", "b"]] as const) {
      expect(() => openRecord(k, o, l, i, sealed)).toThrow();
    }
    const raw = Buffer.from(sealed.slice(3), "base64");
    raw[20]! ^= 1;
    expect(() => openRecord(key, "local", "entries", "a", `v1.${raw.toString("base64")}`)).toThrow();
    expect(() => openRecord(key, "local", "entries", "a", "v2.AAAA")).toThrow(/version/);
    expect(() => openRecord(key, "local", "entries", "a", "v1.AAAA")).toThrow(/version/);
  });

  it("still opens a vault of the first version", async () => {
    // Sealed once by this code, on 2026-12-25, and never to be regenerated: real vaults have this form.
    const kept = JSON.parse(readFileSync(new URL("./fixtures/vault-v1.json", import.meta.url), "utf8"));
    const secret = readSecret(await openText(age, kept.by_phrase, { phrase: kept.phrase }));
    expect(openRecord(secret.key, "local", "entries", "e1", kept.record)).toEqual(kept.doc);
    expect(JSON.parse(await openText(age, kept.arrived, { identity: secret.identity }))).toEqual({ owner: "local", list: "entries", id: "e1", doc: kept.doc });
  });

  it("refuses a secret that is not one", () => {
    expect(() => readSecret('{"format":"hubkit.vault/v2"}')).toThrow(/not a secret/);
    expect(() => readSecret('{"format":"hubkit.vault/v1","key":"AAAA","identity":"x"}')).toThrow(/not a secret/);
  });
});

describe("the vault", () => {
  it("leaves nothing in clear in the file", async () => {
    const file = join(folder(), "app.db");
    const { post, put, vault, db } = setup({}, new DatabaseSync(file));
    const { token } = (await post("/create", { phrase: PHRASE })).body;
    await put(token, "entries", { id: "e1", text: "zanzibar invented" });
    await vault.add("facts", { id: "f1", text: "zanzibar told" });
    db.exec("VACUUM");
    db.close();
    const bytes = readFileSync(file).toString("latin1");
    expect(bytes).not.toMatch(/zanzibar|girafe|AGE-SECRET/);
    expect(bytes).toContain("e1");
  });

  it("is created once, with a strong phrase, then opens and closes", async () => {
    const { post, get, put } = setup();
    expect((await get("")).body).toMatchObject({ state: "new", recovery, recoveryChanged: false });
    expect((await get("/draw")).body.phrase.split(" ")).toHaveLength(6);
    expect((await post("/open", { phrase: PHRASE })).body.code).toBe("new");
    expect(await post("/create", { phrase: "court" })).toMatchObject({ status: 400, body: { code: "weak" } });
    const both = await Promise.all([post("/create", { phrase: PHRASE }), post("/create", { phrase: NEXT })]);
    expect(both.map((b) => b.status).sort()).toEqual([201, 409]);
    const first = both[0]!.status === 201 ? PHRASE : NEXT;
    const { token } = both.find((b) => b.status === 201)!.body;
    expect(await post("/create", { phrase: PHRASE })).toMatchObject({ status: 409, body: { code: "exists" } });

    await put(token, "entries", { id: "e1", text: "one" });
    const read = await get("/records", token);
    expect(read.body).toEqual({ lists: { entries: [{ id: "e1", text: "one" }], facts: [] }, unreadable: 0 });
    expect(read.headers.get("cache-control")).toBe("no-store");
    // Another program of the PC, without what opening gave the page.
    expect(await get("/records")).toMatchObject({ status: 423, body: { code: "closed" } });
    expect(await get("/records", "guess")).toMatchObject({ status: 423 });
    expect((await get("")).body.state).toBe("closed");

    expect((await post("/close", {})).body.state).toBe("closed");
    expect((await get("/records", token)).status).toBe(423);
    expect((await put(token, "entries", { id: "e2" })).status).toBe(423);
    const again = await post("/open", { phrase: first.toUpperCase() });
    expect(again.body.state).toBe("open");
    expect((await get("/records", again.body.token)).body.lists.entries).toHaveLength(1);
    expect((await post("/records", { list: "entries", record: "e1", doc: null }, again.body.token)).status).toBe(200);
    expect((await get("/records", again.body.token)).body.lists.entries).toEqual([]);
  });

  it("closes after 15 minutes without a gesture; reading is not one", async () => {
    const { post, get, put, clock } = setup();
    const { token, closesInMs } = (await post("/create", { phrase: PHRASE })).body;
    expect(closesInMs).toBe(15 * 60_000);
    clock.t += 14 * 60_000;
    expect((await post("/touch", {}, token)).body.closesInMs).toBe(15 * 60_000);
    clock.t += 14 * 60_000;
    await put(token, "entries", { id: "e1" });
    clock.t += 14 * 60_000;
    expect((await get("/records", token)).status).toBe(200);
    clock.t += 60_000;
    expect((await get("/records", token)).status).toBe(423);
    expect((await post("/touch", {}, token)).status).toBe(423);
  });

  it("closes by its own timer, and at the app's word", async () => {
    const { post, get, vault } = setup({ idleMs: 30 });
    const a = (await post("/create", { phrase: PHRASE })).body.token;
    await settle(60);
    expect((await get("", a)).body.state).toBe("closed");
    const b = (await post("/open", { phrase: PHRASE })).body.token;
    vault.close();
    vault.close();
    expect((await get("", b)).body.state).toBe("closed");
  });

  it("makes wrong phrases wait, longer each time, and forgets them at the right one", async () => {
    const { post, clock } = setup();
    await post("/create", { phrase: PHRASE });
    for (let i = 0; i < 5; i += 1) expect(await post("/open", { phrase: NEXT })).toMatchObject({ status: 403, body: { code: "phrase" } });
    const held = await post("/open", { phrase: PHRASE });
    expect(held).toMatchObject({ status: 429, body: { code: "wait" } });
    expect(held.headers.get("retry-after")).toBe("5");
    clock.t += 5000;
    expect((await post("/open", { phrase: NEXT })).status).toBe(403);
    expect((await post("/open", { phrase: NEXT })).headers.get("retry-after")).toBe("10");
    clock.t += 10_000;
    expect((await post("/open", { phrase: PHRASE })).status).toBe(200);
    expect((await post("/open", { phrase: NEXT })).status).toBe(403);
    for (let i = 0; i < 12; i += 1) {
      clock.t += 16 * 60_000;
      await post("/open", { phrase: NEXT });
    }
    expect((await post("/open", { phrase: NEXT })).body.why).toMatch(/15 min/);
  });

  it("takes what arrives closed, in the lists that allow it, without covering what is there", async () => {
    const { post, get, put, vault, db } = setup();
    await expect(vault.add("facts", { id: "f0" })).rejects.toMatchObject({ code: "new" });
    const first = (await post("/create", { phrase: PHRASE })).body.token;
    await put(first, "facts", { id: "f1", text: "mine" });
    vault.close();
    await vault.add("facts", { id: "f1", text: "late" });
    await vault.add("facts", { id: "f2", text: "old" });
    await vault.add("facts", { id: "f2", text: "told" });
    await expect(vault.add("entries", { id: "e1" })).rejects.toMatchObject({ code: "record" });
    await expect(vault.add("facts", { id: "a/b" })).rejects.toMatchObject({ code: "record" });
    // One moved to another id, and one that is noise: neither is taken in, both are counted.
    db.exec("INSERT INTO vault_inbox SELECT owner, list, 'moved', sealed, at FROM vault_inbox WHERE id = 'f2'");
    db.exec("INSERT INTO vault_inbox VALUES ('local', 'facts', 'noise', 'x', '2027')");
    const token = (await post("/open", { phrase: PHRASE })).body.token;
    const read = (await get("/records", token)).body;
    expect(read).toEqual({ lists: { entries: [], facts: [{ id: "f1", text: "mine" }, { id: "f2", text: "told" }] }, unreadable: 2 });
    expect(db.prepare("SELECT id FROM vault_inbox ORDER BY id").all()).toEqual([{ id: "moved" }, { id: "noise" }]);
  });

  it("counts the records that do not open, and gives the others", async () => {
    const { post, get, put, db } = setup();
    const { token } = (await post("/create", { phrase: PHRASE })).body;
    await put(token, "entries", { id: "a", n: 1 });
    await put(token, "entries", { id: "b", n: 2 });
    db.exec("UPDATE vault_records SET sealed = (SELECT sealed FROM vault_records WHERE id = 'a') WHERE id = 'b'");
    db.exec("INSERT INTO vault_records VALUES ('local', 'gone', 'x', 'v1.', '2027')");
    expect((await get("/records", token)).body).toEqual({ lists: { entries: [{ id: "a", n: 1 }], facts: [] }, unreadable: 1 });
  });

  it("changes its phrase, and its recovery key when the app names another", async () => {
    const shared = new DatabaseSync(":memory:");
    const one = setup({}, shared);
    const { token } = (await one.post("/create", { phrase: PHRASE })).body;
    await one.put(token, "entries", { id: "e1" });
    expect((await one.post("/phrase", { phrase: PHRASE, next: "court" }, token)).body.code).toBe("weak");
    expect((await one.post("/phrase", { phrase: "faux", next: NEXT }, token)).body.code).toBe("phrase");
    expect((await one.post("/phrase", { phrase: PHRASE, next: NEXT }, token)).body.state).toBe("open");
    expect((await one.post("/open", { phrase: PHRASE })).status).toBe(403);
    expect((await one.post("/open", { phrase: NEXT })).status).toBe(200);

    const pqKey = await age.generateHybridIdentity();
    const pq = await age.identityToRecipient(pqKey);
    const two = setup({ recovery: pq }, shared);
    expect((await two.get("")).body).toMatchObject({ recovery, recoveryChanged: true });
    expect((await two.post("/recovery", { phrase: NEXT, recovery })).body.code).toBe("recovery");
    expect((await two.post("/recovery", { phrase: NEXT, recovery: pq })).body).toMatchObject({ recovery: pq, recoveryChanged: false });
    expect((await rescue(shared, age, { identity: pqKey })).lists).toEqual({ entries: [{ id: "e1" }] });
    await expect(rescue(shared, age, { identity: recoveryKey })).rejects.toThrow(/does not open/);
  });

  it("draws a new key at each change: an old copy with its old phrase or key reads nothing written since", async () => {
    const s = setup();
    const { token } = (await s.post("/create", { phrase: PHRASE })).body;
    for (let i = 0; i < 20; i += 1) await s.put(token, "entries", { id: `e${i}`, text: "before" });
    const vaultRow = () => s.db.prepare("SELECT recipient, by_phrase, by_recovery FROM vault").get() as Record<string, string>;
    const sealedOf = (id: string) => (s.db.prepare("SELECT sealed FROM vault_records WHERE id = ?").get(id) as { sealed: string }).sealed;
    let copy = vaultRow();
    const change = async (work: () => Promise<{ status: number }>, by: { phrase: string } | { identity: string }, sealed: string, id: string) => {
      const former = sealedOf("e0");
      expect((await work()).status).toBe(200);
      expect((await s.put(token, "entries", { id, text: "after" })).status).toBe(200);
      const old = readSecret(await openText(age, copy[sealed]!, by));
      expect(openRecord(old.key, "local", "entries", "e0", former)).toEqual({ id: "e0", text: "before" });
      for (const now of ["e0", id]) expect(() => openRecord(old.key, "local", "entries", now, sealedOf(now))).toThrow();
      expect(vaultRow().recipient).not.toBe(copy.recipient);
      copy = vaultRow();
    };
    await change(() => s.post("/phrase", { phrase: PHRASE, next: NEXT }, token), { phrase: PHRASE }, "by_phrase", "n1");
    // The recovery key's change goes the same way; here the key stays the same, which the vault takes too.
    await change(() => s.post("/recovery", { phrase: NEXT, recovery }, token), { identity: recoveryKey }, "by_recovery", "n2");
    const back = await rescue(s.db, age, { identity: recoveryKey });
    expect(back.unreadable).toEqual([]);
    expect(back.lists.entries).toHaveLength(22);
    expect((await s.get("/records", token)).body).toMatchObject({ unreadable: 0 });
  });

  it("leaves nothing of the former key in the file: an old copy reads nothing from what SQLite had not erased", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vault-"));
    const file = join(dir, "app.db");
    const raw = openSqlite(file);
    const s = setup({}, raw);
    const inFile = () => [file, `${file}-wal`].filter((f) => existsSync(f)).map((f) => readFileSync(f, "latin1")).join("");
    /** Every sealed text there is now, by a piece of it that no page's edge cuts. */
    const sealed = () => {
      const texts = [...raw.prepare("SELECT sealed AS t FROM vault_records UNION ALL SELECT sealed FROM vault_inbox UNION ALL SELECT by_phrase FROM vault UNION ALL SELECT by_recovery FROM vault").all()] as { t: string }[];
      return texts.map(({ t }) => t.slice(-60, -20));
    };
    try {
      const { token } = (await s.post("/create", { phrase: PHRASE })).body;
      const written: string[] = [];
      for (let i = 0; i < 40; i += 1) await s.put(token, "entries", { id: `e${i}`, text: `first ${i} `.repeat(20) });
      written.push(...sealed());
      // Rewritten and removed: their former rows are in the free pages.
      for (let i = 0; i < 40; i += 2) await s.put(token, "entries", { id: `e${i}`, text: "second" });
      for (let i = 1; i < 40; i += 4) await s.post("/records", { list: "entries", record: `e${i}`, doc: null }, token);
      await s.vault.add("facts", { id: "f1", text: "closed" });
      written.push(...sealed());
      const left = () => written.filter((t) => inFile().includes(t)).length;
      expect(left()).toBeGreaterThan(20);
      expect((await s.post("/phrase", { phrase: PHRASE, next: NEXT }, token)).status).toBe(200);
      expect(left()).toBe(0);
      expect((await s.get("/records", token)).body).toMatchObject({ unreadable: 0 });

      // Another program reads the file during the change: it is made, and the file swept at the next opening.
      written.splice(0, written.length, ...sealed());
      raw.exec("PRAGMA busy_timeout = 50");
      const reader = openSqlite(file);
      reader.exec("BEGIN; SELECT count(*) FROM vault_records;");
      expect((await s.post("/phrase", { phrase: NEXT, next: PHRASE }, token)).status).toBe(200);
      expect(left()).toBeGreaterThan(0);
      reader.exec("COMMIT");
      reader.close();
      expect((await s.post("/open", { phrase: PHRASE })).status).toBe(200);
      expect(left()).toBe(0);

      // The rescue command does the same.
      written.splice(0, written.length, ...sealed());
      const { secret } = await rescue(raw, age, { phrase: PHRASE });
      expect(await newPhrase(raw, age, secret, NEXT, "local", 2)).toBe(true);
      expect(left()).toBe(0);
    } finally {
      s.vault.close();
      raw.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000); // a file written some two hundred times: slow on a busy disk

  it("loses nothing written, sent or opened while the phrase changes", async () => {
    const s = setup();
    const { token } = (await s.post("/create", { phrase: PHRASE })).body;
    const changes = [s.post("/phrase", { phrase: PHRASE, next: NEXT }, token), s.post("/phrase", { phrase: NEXT, next: PHRASE }, token)];
    const writes = Array.from({ length: 10 }, (_, i) => s.put(token, "entries", { id: `e${i}` }));
    const sent = Array.from({ length: 5 }, (_, i) => s.vault.add("facts", { id: `f${i}` }));
    expect((await Promise.all(changes)).map((r) => r.status)).toEqual([200, 200]);
    expect((await Promise.all(writes)).every((r) => r.status === 200)).toBe(true);
    await Promise.all(sent);
    const { body } = await s.get("/records", token);
    expect([body.unreadable, body.lists.entries.length, body.lists.facts.length]).toEqual([0, 10, 5]);
  });

  it("changes nothing when the change cannot be written", async () => {
    const s = setup();
    const { token } = (await s.post("/create", { phrase: PHRASE })).body;
    await s.put(token, "entries", { id: "e1" });
    s.db.exec("CREATE TRIGGER full BEFORE UPDATE ON vault_records BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect((await s.vault.routes.request("/api/vault/phrase", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ phrase: PHRASE, next: NEXT }) })).status).toBe(500);
    expect((await rescue(s.db, age, { phrase: PHRASE })).lists).toEqual({ entries: [{ id: "e1" }] });
    expect((await s.get("/records", token)).body.lists.entries).toEqual([{ id: "e1" }]);
  });

  it("closes when the file changed under it, rather than write with a former key", async () => {
    const s = setup();
    const { token } = (await s.post("/create", { phrase: PHRASE })).body;
    await s.put(token, "entries", { id: "e1" });
    const { secret } = await rescue(s.db, age, { phrase: PHRASE });
    await newPhrase(s.db, age, secret, NEXT, "local", 2);
    expect((await s.put(token, "entries", { id: "e2" })).status).toBe(423);
    const again = (await s.post("/open", { phrase: NEXT })).body.token;
    expect((await s.get("/records", again)).body).toMatchObject({ unreadable: 0, lists: { entries: [{ id: "e1" }] } });
  });

  it("writes nothing when the vault closes while a record is merged: never with the blanked key", async () => {
    const s = setup();
    const { token } = (await s.post("/create", { phrase: PHRASE })).body;
    await s.put(token, "entries", { id: "e", text: "old", mood: "ok" });
    const real = s.db.prepare.bind(s.db);
    let closed = false;
    s.db.prepare = ((sql: string) => {
      if (!closed && sql.startsWith("SELECT sealed FROM vault_records")) {
        closed = true;
        s.vault.close();
      }
      return real(sql);
    }) as typeof s.db.prepare;
    const res = await s.post("/records", { list: "entries", record: "e", doc: { id: "e", text: "new", mood: "ok" }, fields: ["text"] }, token);
    s.db.prepare = real;
    expect([closed, res.status]).toEqual([true, 423]);
    expect(await rescue(s.db, age, { phrase: PHRASE })).toMatchObject({ unreadable: [], lists: { entries: [{ id: "e", text: "old", mood: "ok" }] } });
  });

  it("refuses a foreign page, nobody, a bad record, and a vault of a later version", async () => {
    const { post, put, db } = setup({ check: (_l, _id, doc) => (doc?.bad ? "pas celui-ci" : null) });
    const { token } = (await post("/create", { phrase: PHRASE })).body;
    expect((await post("/open", { phrase: PHRASE }, undefined, { ...JSON_HEADERS, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post("/open", [])).status).toBe(400);
    expect((await put(token, "other", { id: "a" })).body.why).toBe("no such list");
    expect((await put(token, "entries", { id: "a b" })).body.why).toMatch(/id/);
    expect((await post("/records", { list: "entries", record: "a", doc: { id: "b" } }, token)).body.why).toBe("not a record");
    expect((await put(token, "entries", { id: "a", t: "x".repeat(300_000) })).body.why).toMatch(/256/);
    expect((await put(token, "entries", { id: "a", bad: true })).body.why).toBe("pas celui-ci");
    db.exec("UPDATE vault SET format = 'hubkit.vault/v9'");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(post("/open", { phrase: PHRASE })).rejects.toThrow(); // (a 500 in text, not JSON)
    quiet.mockRestore();
    expect((await setup({ ownerOf: () => null }).get("")).status).toBe(401);
  });

  it("is not made with a private key, a bad list or a foreign inbox", () => {
    expect(() => setup({ recovery: recoveryKey })).toThrow(/public half/);
    expect(() => setup({ recovery: "" })).toThrow(/public half/);
    expect(() => setup({ lists: ["No"], inbox: [] })).toThrow(/list/);
    expect(() => setup({ inbox: ["other"] })).toThrow(/inbox/);
  });

  it("keeps two owners apart", async () => {
    const { post, get, put, vault } = setup({ ownerOf: (r) => r.headers.get("x-who") ?? "ana" });
    const { token } = (await post("/create", { phrase: PHRASE })).body;
    await put(token, "entries", { id: "e1" });
    const bob = { ...JSON_HEADERS, "x-who": "bob" };
    const t2 = (await post("/create", { phrase: NEXT }, undefined, bob)).body.token;
    expect((await get("/records", t2)).status).toBe(423);
    await vault.add("facts", { id: "f" }, "bob");
    expect((await get("/records", token)).body.lists).toEqual({ entries: [{ id: "e1" }], facts: [] });
  });
});

describe("the page", () => {
  function page(server: ReturnType<typeof setup>, kept = new Map<string, string>()) {
    const window: any = new EventTarget();
    window.document = new EventTarget();
    window.document.visibilityState = "visible";
    window.location = { protocol: "http:" };
    window.sessionStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
    const net = { off: false, calls: [] as string[] };
    const fetch: any = async (url: string, init: RequestInit) => {
      net.calls.push(`${init.method} ${url}`);
      if (net.off) throw new TypeError("offline");
      return server.vault.routes.request(url, { ...init, headers: { ...(init.headers as object), "sec-fetch-site": "same-origin" } });
    };
    return { window, kept, net, vault: pageVault({ window, fetch }) };
  }

  it("creates, writes, reloads without asking the phrase again, closes", async () => {
    const server = setup();
    const a = page(server);
    const seen: string[] = [];
    a.vault.subscribe(() => seen.push(a.vault.status().state));
    await vi.waitFor(() => expect(a.vault.status().state).toBe("new"));
    const phrase = await a.vault.draw();
    await a.vault.create(phrase);
    const r = createRecords({ lists: ["entries"], places: [a.vault.place()] });
    await r.ready;
    expect(r.status()).toMatchObject({ place: "vault", keeps: true });
    await r.put("entries", { id: "e1", text: "one" }).saved;

    const b = page(server, a.kept);
    await vi.waitFor(() => expect(b.vault.status().state).toBe("open"));
    const r2 = createRecords({ lists: ["entries"], places: [b.vault.place()] });
    await r2.ready;
    expect(r2.all("entries")).toEqual([{ id: "e1", text: "one" }]);
    await b.vault.close();
    expect(b.kept.size).toBe(0);

    // The other tab learns it at its next word, and its write stays on the screen.
    await expect(r.put("entries", { id: "e2" }).saved).rejects.toBeInstanceOf(VaultError);
    expect(a.vault.status().state).toBe("closed");
    expect(r.status()).toMatchObject({ state: "error", failed: 1 });
    await expect(a.vault.open("faux")).rejects.toMatchObject({ code: "phrase", why: "Ce n'est pas la bonne phrase." });
    await a.vault.open(phrase);
    r.retry();
    await vi.waitFor(() => expect(r.status().state).toBe("saved"));
    expect(seen).toEqual(expect.arrayContaining(["loading", "new", "open", "closed"]));
    [a, b].forEach((p) => p.vault.stop());
    [r, r2].forEach((x) => x.close());
  });

  it("keeps what two pages changed in one record, a field apart, still sealed and under the app's rule", async () => {
    const server = setup({ check: (_l, _id, doc) => (doc && doc.mood === "bad" && doc.text === "x" ? "refusé" : null) });
    const a = page(server);
    await vi.waitFor(() => expect(a.vault.status().state).toBe("new"));
    await a.vault.create(await a.vault.draw());
    const open = (p: typeof a) => createRecords({ lists: ["entries"], places: [p.vault.place()] });
    const one = open(a);
    await one.ready;
    await one.put("entries", { id: "e", text: "old", mood: "ok" }).saved;
    const b = page(server, a.kept);
    await vi.waitFor(() => expect(b.vault.status().state).toBe("open"));
    const two = open(b);
    await two.ready;
    await one.put("entries", { id: "e", text: "new", mood: "ok" }).saved;
    await two.put("entries", { ...two.get("entries", "e")!, mood: "calm" }).saved;
    expect(two.get("entries", "e")).toEqual({ id: "e", text: "new", mood: "calm" });
    expect((await server.get("/records", [...a.kept.values()][0])).body.lists.entries).toEqual([{ id: "e", text: "new", mood: "calm" }]);
    expect(JSON.stringify(server.db.prepare("SELECT * FROM vault_records").all())).not.toMatch(/calm|new/);
    // Each half is allowed, not the two together.
    await one.put("entries", { id: "e", text: "x", mood: "ok" }).saved;
    await expect(two.put("entries", { ...two.get("entries", "e")!, mood: "bad" }).saved).rejects.toThrow("refusé");
    const token = [...a.kept.values()][0]!;
    expect((await server.post("/records", { list: "entries", record: "e", doc: { id: "e" }, fields: "text" }, token)).status).toBe(400);
    // One that does not open any more is replaced, as before.
    server.db.exec("UPDATE vault_records SET sealed = 'broken'");
    expect((await server.post("/records", { list: "entries", record: "e", doc: { id: "e", text: "again" }, fields: ["text"] }, token)).body).toEqual({ status: "applied" });
    [a, b].forEach((p) => p.vault.stop());
    [one, two].forEach((r) => r.close());
  });

  it("keeps nothing offline: a write fails, and says so", async () => {
    const server = setup();
    const p = page(server);
    await vi.waitFor(() => expect(p.vault.status().state).toBe("new"));
    await p.vault.create(PHRASE);
    const r = createRecords({ lists: ["entries"], places: [p.vault.place()] });
    await r.ready;
    p.net.off = true;
    await expect(r.put("entries", { id: "e1" }).saved).rejects.toThrow("offline");
    await p.vault.refresh();
    expect(p.vault.status().state).toBe("away");
    expect([...p.kept.keys()]).toEqual(["vault:/api/vault"]);
    p.net.off = false;
    p.window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(p.vault.status().state).toBe("open"));
    const other = createRecords({ lists: ["entries"], places: [p.vault.place()] });
    await other.ready;
    server.db.exec("INSERT INTO vault_records VALUES ('local', 'entries', 'x', 'v1.', '2027')");
    p.window.document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(p.vault.status().unreadable).toBe(1));
    r.close();
    other.close();
    p.vault.stop();
  });

  it("tells a gesture once a minute, and closes with the server", async () => {
    const server = setup({ now: undefined, idleMs: 120 });
    const p = page(server);
    await vi.waitFor(() => expect(p.vault.status().state).toBe("new"));
    await p.vault.create(PHRASE);
    const before = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(before + 61_000);
    p.window.dispatchEvent(new Event("keydown"));
    p.window.dispatchEvent(new Event("keydown"));
    clock.mockRestore();
    await settle();
    expect(p.net.calls.filter((c) => c.endsWith("/touch"))).toHaveLength(1);
    await vi.waitFor(() => expect(p.vault.status().state).toBe("closed"), { timeout: 3000 });
    p.vault.stop();
  });

  it("changes the phrase and the recovery key, and lives without a storage", async () => {
    const shared = new DatabaseSync(":memory:");
    const p = page(setup({}, shared));
    Object.defineProperty(p.window, "sessionStorage", { get: () => { throw new Error("denied"); } });
    await vi.waitFor(() => expect(p.vault.status().state).toBe("new"));
    await p.vault.create(PHRASE);
    await p.vault.changePhrase(PHRASE, NEXT);
    const pq = await age.identityToRecipient(await age.generateHybridIdentity());
    const q = page(setup({ recovery: pq }, shared));
    await vi.waitFor(() => expect(q.vault.status().recoveryChanged).toBe(true));
    await q.vault.changeRecovery(NEXT, pq);
    expect(q.vault.status().recoveryChanged).toBe(false);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let told = 0;
    q.vault.subscribe(() => { if (told++) throw new Error("a drawing that fails"); });
    await q.vault.refresh();
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
    [p, q].forEach((x) => x.vault.stop());
  });

  it("is no place in an artifact", async () => {
    const p = page(setup());
    p.window.claude = { use: () => null };
    expect(await p.vault.place().open()).toBe(false);
    p.vault.stop();
  });
});

describe("the way back", () => {
  async function made() {
    const file = join(folder(), "app.db");
    const s = setup({}, new DatabaseSync(file));
    const { token } = (await s.post("/create", { phrase: PHRASE })).body;
    await s.put(token, "entries", { id: "e1", text: "invented" });
    await s.put(token, "facts", { id: "f1" });
    s.vault.close();
    await s.vault.add("facts", { id: "f1", late: true });
    await s.vault.add("facts", { id: "f2" });
    s.db.close();
    return file;
  }
  const io = (answers: string[]) => {
    const said: string[] = [];
    return { said, io: { age, workFactor: 2, ask: async () => answers.shift() ?? "", say: (l: string) => void said.push(l) } };
  };

  it("restores a copy by the phrase and by the recovery key, whole", async () => {
    const file = await made();
    const out = join(folder(), "copy.json");
    const byPhrase = io([PHRASE]);
    expect(await main(["export", file, "--out", out], byPhrase.io)).toBe(0);
    const lists = { entries: [{ id: "e1", text: "invented" }], facts: [{ id: "f1" }, { id: "f2" }] };
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ format: "hubkit.records/v1", lists });
    expect(byPhrase.said.join()).toMatch(/IN CLEAR/);
    // Never over a file that is there.
    expect(await main(["export", file, "--out", out], io([PHRASE]).io)).toBe(1);
    const byKey = io([` ${recoveryKey}\n`]);
    expect(await main(["check", file, "--recovery"], byKey.io)).toBe(0);
    expect(byKey.said.join()).toMatch(/3 records read, all of them/);
    expect(byKey.said.join()).not.toMatch(/invented/);
  });

  it("gives a new phrase by the recovery key", async () => {
    const file = await made();
    const differ = io([recoveryKey, NEXT, PHRASE]);
    expect(await main(["phrase", file, "--recovery"], differ.io)).toBe(1);
    expect(differ.said.join()).toMatch(/nothing was changed/);
    expect(await main(["phrase", file, "--recovery"], io([recoveryKey, "court", "court"]).io)).toBe(1);
    expect(await main(["phrase", file, "--recovery"], io([recoveryKey, NEXT, NEXT]).io)).toBe(0);
    // What had arrived closed is still there, and the recovery key still opens it.
    const checked = io([NEXT]);
    expect(await main(["check", file], checked.io)).toBe(0);
    expect(checked.said.join()).toMatch(/3 records read, all of them/);
    expect(await main(["check", file, "--recovery"], io([recoveryKey]).io)).toBe(0);
    const old = io([PHRASE]);
    expect(await main(["check", file], old.io)).toBe(1);
    expect(old.said).toEqual(["this phrase does not open this vault"]);
  });

  it("names what does not open, and refuses a wrong command", async () => {
    const file = await made();
    const db = new DatabaseSync(file);
    db.exec("INSERT INTO vault_records VALUES ('local', 'entries', 'bad', 'v1.', '2027')");
    db.exec("INSERT INTO vault_inbox SELECT owner, list, 'moved', sealed, at FROM vault_inbox WHERE id = 'f2'");
    db.close();
    const r = io([PHRASE]);
    expect(await main(["check", file], r.io)).toBe(1);
    expect(r.said.join()).toMatch(/2 NOT readable: entries\/bad, facts\/moved/);
    for (const args of [[], ["check"], ["burn", file], ["export", file], ["check", file, "more"], ["check", `${file}.none`]]) expect(await main(args, io([]).io)).toBe(2);
    expect(await main(["check", file, "--owner", "bob"], io([PHRASE]).io)).toBe(1);
  });

  it("asks on a terminal without showing, and reads a pipe line by line", async () => {
    const pipe = new PassThrough() as any;
    const shown: string[] = [];
    const ask = terminalAsk(pipe, { write: (s: string) => shown.push(s) } as any);
    pipe.write("one\r\ntwo\nlast");
    expect(await ask("A? ")).toBe("one");
    expect(await ask("B? ")).toBe("two");
    pipe.end();
    expect(await ask("C? ")).toBe("last");

    const tty = new PassThrough() as any;
    const modes: boolean[] = [];
    Object.assign(tty, { isTTY: true, setRawMode: (m: boolean) => modes.push(m) });
    const answer = terminalAsk(tty, { write: (s: string) => shown.push(s) } as any)("Phrase: ");
    tty.write("abx");
    tty.write("\u007fc\r");
    expect(await answer).toBe("abc");
    expect(modes).toEqual([true, false]);
    expect(shown.join("")).not.toMatch(/ab/);
  });
});
