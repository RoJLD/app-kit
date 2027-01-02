// An account found again with its recovery code, and what a stolen code can do (src/accounts/recovery.ts): the real library
// and the page's own helper, a device's passkeys made in memory.
import * as webauthn from "@simplewebauthn/server";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Accounts, ACCOUNTS_MIGRATION, newRecoveryCode, passkeyAuth, RECOVERY_MIGRATION, SESSION_CARE_MIGRATION, SIGN_IN_TRACE_MIGRATION, type NewWay } from "../src/accounts/index.ts";
import { asToday } from "../src/alone/entry.ts";
import { runAlone } from "../src/alone/index.ts";
import { mountAccount, mountRecover, showRecoveryCode } from "../src/client/account.js";
import { createSignIn } from "../src/client/passkey.js";
import { createOpening, OPENING_MIGRATION } from "../src/opening/index.ts";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";
import { device } from "./passkey-device.ts";

const AT = "https://house.example.org", DAY = 86_400_000;
const TABLES = ACCOUNTS_MIGRATION + SIGN_IN_TRACE_MIGRATION + SESSION_CARE_MIGRATION + RECOVERY_MIGRATION;

function browser(app: Hono, keys = device(AT)) {
  const jar = new Map<string, string>();
  const call = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    headers.set("host", new URL(AT).host);
    if (init.method === "POST") headers.set("origin", AT);
    const res = await app.request(AT + path, { ...init, headers });
    for (const line of res.headers.getSetCookie()) {
      const [name = "", value = ""] = line.split(";")[0]!.split("=");
      if (value && !/max-age=0/i.test(line)) jar.set(name, value);
      else jar.delete(name);
    }
    return res;
  };
  const post = (path: string, body: unknown = {}) => call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { jar, keys, call, post, ...createSignIn({ fetch: call as typeof fetch, credentials: keys }) };
}

function house(store = ":memory:") {
  const raw = openSqlite(store);
  raw.exec(TABLES);
  const db = sqliteDb(raw), clock = { at: Date.now() }, told: NewWay[] = [];
  const accounts = new Accounts(db, { now: () => new Date(clock.at), trace: true, care: { tell: (w) => told.push(w) }, recovery: true });
  let u = 0;
  const auth = passkeyAuth(accounts, { origin: AT, name: "House", cookie: "house", lib: webauthn, newUserId: () => `user-${++u}` });
  const app = new Hono();
  app.route("/", auth.routes);
  app.post("/erase", async (c) => (await auth.unsure(c, { forGood: true })) ?? c.json({ erased: true }));
  return { raw, db, clock, told, accounts, app, at: (keys?: ReturnType<typeof device>) => browser(app, keys) };
}

/** Alice, her phone, and the code she noted. */
async function alice() {
  const h = house(), phone = h.at();
  const { recovery } = await phone.register({ displayName: "Alice", deviceLabel: "Android" });
  return { ...h, phone, code: recovery as string };
}

afterEach(() => vi.unstubAllGlobals());

describe("the recovery code", () => {
  it("comes once with the account, and the store keeps its hash alone", async () => {
    const { phone, code, db } = await alice();
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{5}-){4}[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(JSON.stringify(await db.all("SELECT * FROM auth_recovery"))).not.toContain(code);
    expect((await phone.me()).recovery).toMatchObject({ drawnAt: expect.any(String), until: null, entered: null });
    expect((await phone.register()).recovery).toBeUndefined(); // one more passkey changes no code
    expect(await phone.kept()).toMatchObject({ recovery: true });
    expect(newRecoveryCode()).not.toBe(newRecoveryCode());
  });

  it("makes a new passkey when all are lost, ends what was open, tells the person, and serves once", async () => {
    const { phone, code, at, told, accounts } = await alice();
    const pc = at();
    const typed = ` ${code.toLowerCase().replaceAll("-", " ").replaceAll("0", "o").replaceAll("1", "l")} `;
    const back = await pc.recover(typed, { deviceLabel: "PC Windows" });
    expect(back).toMatchObject({ user: { id: "user-1", displayName: "Alice" }, recovery: expect.stringMatching(/-/) });
    expect(back.recovery).not.toBe(code);
    expect(told).toEqual([{ userId: "user-1", kind: "recovered", device: null }]);
    expect(await phone.me()).toBeNull();
    expect((await pc.me()).passkeys.map((k: { deviceLabel: string }) => k.deviceLabel)).toEqual(["Android", "PC Windows"]);
    await expect(at().recover(code)).rejects.toMatchObject({ status: 403 });
    await at().recover(back.recovery);
    expect((await accounts.events()).map((e) => e.kind)).toEqual(["recovered", "refused-recovery", "recovered", "sign-up"]);
  });

  it("opens nothing when it is wrong, changed, or used by another at the same time", async () => {
    const { phone, code, at, accounts } = await alice();
    for (const bad of ["", "AAAAA", newRecoveryCode(), 42, null]) expect((await at().post("/auth/recover/options", { code: bad })).status).toBe(403);
    const key = (id: string) => ({ id, userId: "user-1", publicKey: "AQID", counter: 0, transports: [], deviceLabel: null });
    const both = await Promise.all([accounts.recover(code, key("one")), accounts.recover(code, key("two"))]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await accounts.passkeysOf("user-1")).toHaveLength(2);
    await phone.signIn();
    const { code: second } = await phone.drawRecovery();
    expect(await accounts.recoveryOf(both.find(Boolean)!.recovery)).toBeNull();
    expect(await accounts.recoveryOf(second)).toBe("user-1");
  });

  it("is asked again at the end, and its challenge makes no passkey by another way", async () => {
    const { phone, code, at, db } = await alice();
    const eve = at();
    const options = async () => (await (await eve.post("/auth/recover/options", { code })).json()) as { challenge: string };
    await options();
    expect((await eve.post("/auth/recover/verify", { code: newRecoveryCode(), response: {} })).status).toBe(403);
    await options();
    expect((await eve.post("/auth/register/verify", { response: {} })).status).toBe(400);
    // The other way round too: a passkey more, asked signed in, is no recovery.
    await phone.post("/auth/register/options", {});
    expect((await phone.post("/auth/recover/verify", { code, response: {} })).status).toBe(400);
    expect(await db.all("SELECT 1 FROM credentials")).toHaveLength(1);
  });
});

describe("a stolen code", () => {
  const REFUSED = [403, "held"];
  const answer = async (res: Response) => [res.status, ((await res.json()) as { code?: string }).code];

  it("erases nothing and takes nobody off for seven days, by any passkey or session it leads to", async () => {
    const { phone, code, at, clock } = await alice();
    const thief = at();
    await thief.recover(code);
    const theirs = (await thief.me()).passkeys[0].id;
    const second = at();
    for (const who of [thief, second]) {
      for (const [path, body] of [["/erase"], ["/auth/passkeys/remove", { id: theirs }], ["/auth/logout/others"], ["/auth/sessions/close", { id: "x" }], ["/auth/recover/undo"]] as const) {
        expect(await answer(await who.post(path, body))).toEqual(REFUSED);
      }
      if (who === second) break;
      // One more passkey, then a sign-in with it: held as the first.
      second.jar.set("__Host-house_session", thief.jar.get("__Host-house_session")!);
      await second.register();
      second.jar.clear();
      await second.signIn();
    }
    clock.at += 6 * DAY;
    await thief.signIn();
    expect(await answer(await thief.post("/erase"))).toEqual(REFUSED);
    // The person, from their phone, is not held.
    await phone.signIn();
    expect((await phone.post("/erase")).status).toBe(200);
    clock.at += DAY + 1;
    await thief.signIn();
    expect((await thief.post("/erase")).status).toBe(200);
  });

  it("is put out by the person's own passkey, with its passkeys, its sessions and the code it was shown", async () => {
    const { phone, code, at, accounts, told } = await alice();
    const thief = at();
    const { recovery } = await thief.recover(code);
    await thief.register();
    await phone.signIn();
    expect((await phone.me()).recovery.entered).toMatchObject({ at: expect.any(String) });
    const { recovery: mine } = await phone.undoRecovery();
    expect(await thief.me()).toBeNull();
    await expect(thief.signIn()).rejects.toMatchObject({ status: 401 });
    await expect(at().recover(recovery)).rejects.toMatchObject({ status: 403 });
    expect((await phone.me()).passkeys).toHaveLength(1);
    expect((await phone.me()).recovery.entered).toBeNull();
    expect(await accounts.recoveryOf(mine)).toBe("user-1");
    await expect(phone.undoRecovery()).rejects.toMatchObject({ status: 409 });
    expect(await accounts.recoveryOf(mine)).toBe("user-1"); // refused, it changed no code
    expect(told.map((w) => w.kind)).toContain("recovered");
  });

  it("is worth nothing once its passkey is taken off, even weeks later", async () => {
    const { phone, code, at, clock, accounts } = await alice();
    const thief = at();
    const { recovery } = await thief.recover(code, { deviceLabel: "Eve" });
    clock.at += 20 * DAY;
    await accounts.tidy();
    await phone.signIn();
    await phone.removePasskey((await phone.me()).passkeys.find((k: { deviceLabel: string }) => k.deviceLabel === "Eve").id);
    expect(await accounts.recoveryOf(recovery)).toBeNull();
    expect((await phone.me()).recovery.drawnAt).toBeNull();
  });

  it("gives its holder no key of the opening setting, and a key of the computer lets its owner put them out", async () => {
    const raw = openSqlite(":memory:");
    raw.exec(TABLES + OPENING_MIGRATION);
    const db = sqliteDb(raw);
    const opening = createOpening({ db, port: 8860, name: "House", cookie: "house", lib: webauthn, trace: true, care: {}, recovery: true });
    await opening.store.open("private", AT, "Ann");
    const app = new Hono();
    app.route("/", opening.routes);
    const phone = browser(app), thief = browser(app), pc = browser(app);
    await phone.post("/auth/key", { key: await opening.store.ownerKey() });
    const { recovery } = await phone.register(); // her first passkey: the code comes with it
    await thief.recover(recovery);
    for (const [path, body] of [["/api/opening/people", { id: "local" }], ["/api/opening", { level: "private", origin: "https://other.example.org" }]] as const) {
      expect(await answer(await thief.post(path, body))).toEqual(REFUSED);
    }
    await pc.post("/auth/key", { key: await opening.store.ownerKey() });
    await pc.undoRecovery();
    expect(await thief.me()).toBeNull();
    expect((await pc.me()).passkeys).toHaveLength(1);
  });
});

it("needs the care, and a day at least", () => {
  const db = sqliteDb(openSqlite(":memory:"));
  expect(() => new Accounts(db, { recovery: true })).toThrow("needs care");
  expect(() => new Accounts(db, { care: {}, recovery: { holdDays: 0 } })).toThrow("1 day");
  expect(new Accounts(db, { care: {}, recovery: { holdDays: 3 } }).holdDays).toBe(3);
});

describe("from the computer that runs the app", () => {
  it("a link of one hour lets somebody back in, held like the rest; a copy put back brings no code back", async () => {
    const root = mkdtempSync(join(tmpdir(), "rescue-"));
    vi.stubEnv("HUB_APP_COPIES", join(root, "copies"));
    try {
      writeFileSync(join(root, "kit.json"), JSON.stringify({ app: "house", alone: { port: 8861, store: "data/app.db" } }));
      const said: string[] = [];
      const run = async (...argv: string[]) => { said.length = 0; return runAlone(root, ["rescue", ...argv], { say: (l) => said.push(l) }); };
      expect(await run()).toBe(2);
      const { mkdirSync, copyFileSync } = await import("node:fs");
      mkdirSync(join(root, "data"), { recursive: true });
      const store = join(root, "data", "app.db"), h = house(store), phone = h.at();
      const { recovery: first } = await phone.register({ displayName: "Alice" });
      await h.at().register({ displayName: "Bo" });
      h.raw.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      const copy = join(root, "copy.db");
      copyFileSync(store, copy);
      expect(await run()).toBe(0);
      expect(said.join("\n")).toContain("Alice (user-1), 1 passkey, a recovery code");
      expect(await run("Eve", "--apply")).toBe(2);
      expect(await run("alice", "--at", AT)).toBe(0);
      expect(said.join()).not.toContain("#rescue=");
      expect(await run("alice", "--at", AT, "--apply")).toBe(0);
      const code = /#rescue=([0-9A-Z-]+)/.exec(said.join("\n"))![1]!;
      expect(await h.accounts.recoveryOf(first)).toBe("user-1"); // their own still is
      const pc = h.at();
      const back = await pc.recover(code);
      expect((await pc.post("/erase")).status).toBe(403);
      await expect(h.at().recover(first)).rejects.toMatchObject({ status: 403 });
      expect(await run("user-1", "--at", AT, "--apply")).toBe(0);
      const late = /#rescue=([0-9A-Z-]+)/.exec(said.join("\n"))![1]!;
      h.clock.at += 61 * 60_000;
      expect(await h.accounts.recoveryOf(late)).toBeNull();
      h.raw.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      expect(asToday(copy, store)).toBe(true);
      const again = openSqlite(copy), old = new Accounts(sqliteDb(again), { care: {}, recovery: true });
      expect([await old.recoveryOf(first), await old.recoveryOf(back.recovery)]).toEqual([null, "user-1"]);
      for (const db of [again, h.raw]) db.close(); // Windows keeps the files of an open store
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("on the page", () => {
  const settle = () => new Promise((ok) => setTimeout(ok, 60));
  const press = async (label: string) => {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent === label);
    if (!b) throw new Error(`no « ${label} » in ${document.body.textContent}`);
    b.click();
    await settle();
  };
  const page = (hash = "") => {
    const window = new Window({ url: `${AT}/${hash}` });
    vi.stubGlobal("document", window.document);
    vi.stubGlobal("location", window.location);
    vi.stubGlobal("history", window.history);
    document.body.innerHTML = '<section id="here"></section><section id="code" hidden></section>';
  };

  it("a lost passkey is replaced with the link's code, and the new code must be noted", async () => {
    const { code, at } = await alice();
    page(`#rescue=${code}`);
    const pc = at(), done = vi.fn();
    mountRecover("#here", { signIn: pc as never, deviceLabel: "Mac", done });
    expect(location.hash).toBe("");
    document.querySelector("form")!.dispatchEvent(new (document.defaultView as unknown as Window).Event("submit", { cancelable: true }) as never);
    await settle();
    expect(document.querySelector("[data-recovery-code] code")!.textContent).toMatch(/^.{29}$/);
    expect(done).not.toHaveBeenCalled();
    await press("C'est noté");
    expect(done).toHaveBeenCalledWith({ id: "user-1", displayName: "Alice" });
    const shown = showRecoveryCode("#code", "ABCDE");
    await press("C'est noté");
    await shown;
  });

  it("the panel warns whoever is held, and lets the person put them out and change the code", async () => {
    const { code, at, phone } = await alice();
    page();
    const pc = at();
    await pc.recover(code);
    await mountAccount("#here", { signIn: pc as never });
    expect(document.querySelector("[role=note]")!.textContent).toContain("protection contre le vol");
    expect(document.body.textContent).not.toContain("Retirer");
    await phone.signIn();
    await mountAccount("#here", { signIn: phone as never });
    await press("Ce n'est pas moi");
    expect(document.querySelector("[role=alert]")).toBeNull();
    const first = document.querySelector("[data-recovery-code] code")!.textContent;
    await press("C'est noté");
    await press("Changer de code");
    await press("Oui, changer");
    expect(document.querySelector("[data-recovery-code] code")!.textContent).not.toBe(first);
    expect(document.body.textContent).toContain("Il n'est montré qu'une fois");
  });
});
