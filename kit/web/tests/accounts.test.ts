import * as webauthn from "@simplewebauthn/server";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Accounts, ACCOUNTS_MIGRATION, passkeyAuth, randomToken, sha256, type PasskeyConfig } from "../src/accounts/index.ts";
import { b64urlToBuf, bufToB64url, createSignIn, deviceLabel, inAppBrowser, passkeyAdvice, PASSKEY_TEXTS, PASSKEY_TEXTS_TU, passkeysAvailable, saysPasskey } from "../src/client/passkey.js";
import { Invitations, INVITATIONS_MIGRATION, SESSION_CARE_MIGRATION, tidyHourly, type NewWay, type SessionCare, SIGN_IN_TRACE_MIGRATION, TRACE_REFUSALS } from "../src/accounts/index.ts";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";
import { device, type Device } from "./passkey-device.ts";

const ORIGIN = "http://localhost:8860";
type Json = Record<string, unknown>;

function host(cfg: Partial<PasskeyConfig> = {}, migration = ACCOUNTS_MIGRATION, sessions?: "sessions", trace = false) {
  const raw = openSqlite(":memory:");
  raw.exec(migration);
  if (trace) raw.exec(SIGN_IN_TRACE_MIGRATION);
  const db = sqliteDb(raw);
  const clock = { at: Date.UTC(2026, 11, 25, 10) };
  const accounts = new Accounts(db, { now: () => new Date(clock.at), sessions, trace });
  let u = 0;
  const auth = passkeyAuth(accounts, { origin: ORIGIN, name: "Troupe", cookie: "troupe", lib: webauthn, newUserId: () => `user-${++u}`, ...cfg });
  const app = new Hono();
  app.route("/", auth.routes);
  app.get("/who", async (c) => c.json({ user: await auth.currentUser(c), same: auth.sameOrigin(c) }));
  app.post("/forget", (c) => {
    auth.forget(c);
    return c.body(null, 204);
  });
  return { app, db, raw, accounts, clock };
}

/** A browser on the page: its cookies, its origin on each write, the kit's own helper, and a device's passkeys. */
function browser(app: Hono, { origin = ORIGIN as string | null, keys = device(ORIGIN) as Device } = {}) {
  const jar = new Map<string, string>();
  const set: string[] = [];
  const call = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    if (origin && init.method === "POST") headers.set("origin", origin);
    const res = await app.request(path, { ...init, headers });
    for (const line of res.headers.getSetCookie()) {
      set.push(line);
      const [name = "", value = ""] = line.split(";")[0]!.split("=");
      if (value && !/max-age=0/i.test(line)) jar.set(name, value);
      else jar.delete(name);
    }
    return res;
  };
  const post = (path: string, body: unknown) => call(path, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { jar, set, call, post, keys, ...createSignIn({ fetch: call as typeof fetch, credentials: keys }) };
}

afterEach(() => vi.unstubAllGlobals());

it("keeps the trace as long as the app says", async () => {
  const raw = openSqlite(":memory:");
  raw.exec(ACCOUNTS_MIGRATION + SIGN_IN_TRACE_MIGRATION);
  const db = sqliteDb(raw), clock = { at: Date.UTC(2027, 0, 1) }, accounts = new Accounts(db, { now: () => new Date(clock.at), trace: { days: 7 } });
  await accounts.note("refused-invite");
  clock.at += 8 * 86_400_000;
  expect(await accounts.events()).toEqual([]);
  await accounts.note("refused-invite");
  expect(await db.all("SELECT 1 FROM auth_events")).toHaveLength(1);
  for (const days of [0, 1.5, 400]) expect(() => new Accounts(db, { trace: { days } })).toThrow("1 to 365");
});

describe("what is past its time", () => {
  const DAY = 86_400_000;
  async function quiet() {
    const raw = openSqlite(":memory:");
    raw.exec(ACCOUNTS_MIGRATION + SIGN_IN_TRACE_MIGRATION + SESSION_CARE_MIGRATION);
    const db = sqliteDb(raw), clock = { at: Date.UTC(2027, 0, 1) };
    const accounts = new Accounts(db, { now: () => new Date(clock.at), trace: { days: 7 }, care: {} });
    await accounts.addPasskey({ id: "k", userId: "ann", publicKey: "AQID", counter: 0, transports: [], deviceLabel: null }, "Ann");
    const token = await accounts.openSession("ann");
    await accounts.sessionUser(token); // seen once
    await accounts.note("sign-in", { userId: "ann" });
    const left = async () => [await db.all("SELECT 1 FROM auth_events"), await db.all("SELECT 1 FROM auth_sessions"), await db.all("SELECT 1 FROM auth_session_care")].map((r) => r.length);
    return { accounts, clock, left };
  }

  it("is erased with nobody there, and not before", async () => {
    vi.useFakeTimers();
    try {
      const { accounts, clock, left } = await quiet();
      const stop = tidyHourly(accounts);
      clock.at += 6 * DAY;
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(await left()).toEqual([1, 1, 1]);
      clock.at += 2 * DAY;
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(await left()).toEqual([0, 1, 1]);
      clock.at += 7 * DAY; // unused for two weeks
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(await left()).toEqual([0, 0, 0]);
      stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes with the next call to the sign-in, where there is no clock", async () => {
    const { accounts, clock, left } = await quiet();
    const { routes } = passkeyAuth(accounts, { origin: ORIGIN, name: "House", cookie: "house", lib: webauthn });
    clock.at += 8 * DAY;
    expect((await routes.request("/auth/mode")).status).toBe(200);
    expect((await left())[0]).toBe(0);
  });

  it("says once that it could not, and goes on", async () => {
    vi.useFakeTimers();
    const said: string[] = [];
    try {
      const stop = tidyHourly(new Accounts(sqliteDb(openSqlite(":memory:"))), (l) => said.push(l)); // no table
      await vi.advanceTimersByTimeAsync(3 * 3_600_000);
      stop();
    } finally {
      vi.useRealTimers();
    }
    expect(said).toHaveLength(1);
  });
});

describe("the care of the sessions", () => {
  const AT = "https://house.example.org";
  const DAY = 86_400_000;
  function house(care: SessionCare | undefined = {}, origin = AT) {
    const raw = openSqlite(":memory:");
    raw.exec(ACCOUNTS_MIGRATION + SESSION_CARE_MIGRATION + INVITATIONS_MIGRATION);
    const db = sqliteDb(raw), clock = { at: Date.UTC(2027, 0, 1) }, told: NewWay[] = [];
    const accounts = new Accounts(db, { now: () => new Date(clock.at), care: care && { tell: (w) => void told.push(w), ...care } });
    let u = 0;
    const auth = passkeyAuth(accounts, { origin, name: "House", cookie: "house", lib: webauthn, newUserId: () => `user-${++u}`, invitations: new Invitations(db), firstFree: true });
    const app = new Hono().route("/", auth.routes);
    app.post("/api/export", async (c) => (await auth.unsure(c)) ?? c.json({ all: true }));
    const at = (keys = device(origin)) => browser(app, { origin, keys });
    return { app, db, accounts, clock, told, at };
  }

  it("ends a session nobody used for two weeks, and keeps the one that is used", async () => {
    const { at, clock, db, accounts } = house();
    const alice = at();
    await alice.register({ displayName: "Alice" });
    for (let i = 0; i < 2; i++) {
      clock.at += 13 * DAY;
      expect(await alice.me()).not.toBeNull();
    }
    await alice.signIn();
    clock.at += 14 * DAY;
    expect(await alice.me()).toBeNull();
    expect(await accounts.sessionsOf("user-1")).toEqual([]);
    // A session from before the care is not ended by it.
    await alice.signIn();
    await db.run("DELETE FROM auth_session_care");
    clock.at += 20 * DAY;
    expect(await alice.me()).not.toBeNull();
  });

  it("asks for the passkey again before a serious act, once for some minutes", async () => {
    const { at, clock, app } = house();
    const alice = at();
    await alice.register({ displayName: "Alice" });
    const out = () => alice.sure(async () => {
      const res = await alice.post("/api/export", {});
      if (!res.ok) throw Object.assign(new Error("no"), await res.json());
      return res.json();
    });
    expect((await alice.post("/api/export", {})).status).toBe(200);
    clock.at += 5 * 60_000;
    const no = await alice.post("/api/export", {});
    expect([no.status, await no.json()]).toMatchObject([403, { code: "recheck" }]);
    // Whoever holds the phone unlocked adds no key of theirs, and takes none off.
    expect((await alice.post("/auth/register/options", {})).status).toBe(403);
    expect((await alice.post("/auth/passkeys/remove", { id: "x" })).status).toBe(403);
    expect((await alice.post("/auth/invitations", { name: "Eve" })).status).toBe(403); // nor lets a friend in
    expect(await out()).toEqual({ all: true });
    expect((await alice.post("/api/export", {})).status).toBe(200);
    clock.at += 5 * 60_000;
    await alice.register({ deviceLabel: "Android" }); // the page's helper asks by itself
    expect((await alice.me()).passkeys).toHaveLength(2);
    // Somebody else's passkey proves nothing here.
    const bo = at();
    await bo.register({ displayName: "Bo", invite: (await alice.drawInvitation("Bo")).code });
    clock.at += 5 * 60_000;
    bo.jar.set("__Host-house_session", alice.jar.get("__Host-house_session")!);
    const mixed = createSignIn({ fetch: bo.call as typeof fetch, credentials: { ...bo.keys, get: ((o: { publicKey: Json }) => bo.keys.get({ publicKey: { ...o.publicKey, allowCredentials: [] } } as never)) as never } });
    await expect(mixed.sure(async () => { throw Object.assign(new Error("no"), { code: "recheck" }); })).rejects.toMatchObject({ status: 401 });
    expect((await browser(app, { origin: AT }).post("/auth/recheck/options", {})).status).toBe(401);
  });

  it("asks nothing of an app without it, nor on this computer's own address", async () => {
    for (const h of [house(undefined, ORIGIN), house({}, ORIGIN)]) {
      const alice = h.at();
      await alice.register({ displayName: "Alice" });
      h.clock.at += DAY;
      expect((await alice.post("/api/export", {})).status).toBe(200);
      await alice.register();
    }
  });

  it("tells the person of a device their account never came from, and of a passkey more", async () => {
    const { at, told, db } = house({ tell: undefined });
    void told;
    const h = house();
    const alice = h.at();
    await alice.register({ displayName: "Alice" });
    await alice.signOut();
    await alice.signIn();
    expect(h.told).toEqual([]);
    const elsewhere = h.at(alice.keys);
    await elsewhere.signIn();
    await elsewhere.signIn();
    expect(h.told).toEqual([{ userId: "user-1", kind: "sign-in", device: null }]);
    await elsewhere.register();
    expect(h.told.at(-1)).toMatchObject({ userId: "user-1", kind: "passkey-added" });
    expect(JSON.stringify(await h.db.all("SELECT * FROM auth_devices"))).not.toContain(alice.jar.get("__Host-house_device")!);
    // Nobody to tell: nothing breaks.
    const quiet = at();
    await quiet.register({ displayName: "Bo" });
    await at(quiet.keys).signIn();
    expect(await db.all("SELECT 1 FROM auth_devices")).toHaveLength(2);
  });
});

describe("invitations of one use", () => {
  /** Alice made the first account, with the host's code. */
  async function house() {
    const raw = openSqlite(":memory:");
    raw.exec(ACCOUNTS_MIGRATION + INVITATIONS_MIGRATION + SIGN_IN_TRACE_MIGRATION);
    const db = sqliteDb(raw), clock = { at: Date.UTC(2027, 0, 1) }, now = () => new Date(clock.at);
    const accounts = new Accounts(db, { now, trace: true });
    let u = 0;
    const auth = passkeyAuth(accounts, { origin: ORIGIN, name: "House", cookie: "house", lib: webauthn, newUserId: () => `user-${++u}`, invite: "first-code", invitations: new Invitations(db, { now }) });
    const app = new Hono().route("/", auth.routes);
    const alice = browser(app);
    await alice.register({ displayName: "Alice", invite: "first-code" });
    return { app, db, accounts, clock, alice };
  }

  it("lets one person in, once, and the shared code makes the first account alone", async () => {
    const { app, db, accounts, alice } = await house();
    await expect(browser(app).register({ displayName: "Eve", invite: "first-code" })).rejects.toThrow("incorrect");
    const { code, invitation } = await alice.drawInvitation("Bo, du 3e");
    expect(JSON.stringify(await db.all("SELECT * FROM invitations"))).not.toContain(code);
    expect(await alice.invitations()).toEqual({ may: true, invitations: [invitation] });
    const bo = browser(app);
    // The device's window closed once: the same code still serves.
    expect((await bo.post("/auth/register/options", { displayName: "Bo", invite: code })).status).toBe(200);
    await bo.register({ displayName: "Bo", invite: code });
    expect(await accounts.count()).toBe(2);
    await expect(browser(app).register({ displayName: "Eve", invite: code })).rejects.toThrow("incorrect");
    expect(await alice.invitations()).toEqual({ may: true, invitations: [] });
    // Who was invited invites nobody.
    expect(await bo.invitations()).toEqual({ may: false });
    await expect(bo.drawInvitation("Cy")).rejects.toMatchObject({ status: 403 });
    await expect(browser(app).drawInvitation("Cy")).rejects.toMatchObject({ status: 401 });
    expect(await (await bo.call("/auth/mode")).json()).toEqual({ mode: "passkey", invite: true });
  });

  it("with `firstFree`, lets the first come with no code, and nobody after", async () => {
    const raw = openSqlite(":memory:");
    // An app with an `invitations` table of its own names the kit's otherwise.
    raw.exec(`CREATE TABLE invitations (id TEXT);${ACCOUNTS_MIGRATION}${INVITATIONS_MIGRATION.replaceAll(/invitations(?=_user| \()/g, "sign_up_codes")}${SIGN_IN_TRACE_MIGRATION}`);
    const db = sqliteDb(raw), accounts = new Accounts(db, { trace: true, localUser: "local" });
    // What this computer wrote before the accounts: nobody's.
    await db.run("INSERT INTO users (id, display_name, created_at) VALUES ('local', 'Moi', '2026-01-01')");
    let u = 0;
    const made = (more: object) => new Hono().route("/", passkeyAuth(accounts, { origin: ORIGIN, name: "House", cookie: "house", lib: webauthn, newUserId: () => `user-${++u}`, invitations: new Invitations(db, { table: "sign_up_codes" }), ...more }).routes);
    await expect(browser(made({})).register({ displayName: "Alice" })).rejects.toThrow("incorrect");
    // `invite` set, the first account needs it all the same.
    await expect(browser(made({ firstFree: true, invite: "first-code" })).register({ displayName: "Alice" })).rejects.toThrow("incorrect");
    const app = made({ firstFree: true });
    const [alice, eve] = [browser(app), browser(app)];
    expect(await alice.mode()).toEqual({ mode: "passkey", invite: false });
    // Eve asked while nobody was here, and comes second.
    expect((await eve.post("/auth/register/options", { displayName: "Eve" })).status).toBe(200);
    await alice.register({ displayName: "Alice" });
    expect(await alice.mode()).toEqual({ mode: "passkey", invite: true });
    await expect(eve.register({ displayName: "Eve" })).rejects.toThrow("incorrect");
    const { code } = await alice.drawInvitation("Bo");
    await browser(app).register({ displayName: "Bo", invite: code });
    expect([await accounts.count(), (await alice.invitations()).may]).toEqual([2, true]);
  });

  it("gives an account to one of two who use the same code at once", async () => {
    const { app, accounts, alice } = await house();
    const { code } = await alice.drawInvitation("Bo");
    const [a, b] = [browser(app), browser(app)];
    const asked = [];
    for (const who of [a, b]) asked.push((await (await who.post("/auth/register/options", { displayName: "Bo", invite: code })).json()) as Json);
    const finish = async (who: typeof a, options: Json) => {
      const made = await who.keys.create({ publicKey: { ...options, challenge: b64urlToBuf(options.challenge as string), user: { ...(options.user as Json), id: b64urlToBuf((options.user as Json).id as string) } } } as never) as PublicKeyCredential;
      const r = made.response as AuthenticatorAttestationResponse;
      return (await who.post("/auth/register/verify", { response: { id: made.id, rawId: bufToB64url(made.rawId), type: made.type, clientExtensionResults: {}, response: { clientDataJSON: bufToB64url(r.clientDataJSON), attestationObject: bufToB64url(r.attestationObject) } } })).status;
    };
    expect([await finish(a, asked[0]!), await finish(b, asked[1]!)]).toEqual([400, 201]);
    expect(await accounts.count()).toBe(2);
  });

  it("ends by itself, or when it is withdrawn, even with the person half way", async () => {
    const { app, clock, accounts, alice } = await house();
    const late = await alice.drawInvitation("Bo"), gone = await alice.drawInvitation("Cy");
    await alice.withdrawInvitation(gone.invitation.id);
    await expect(alice.withdrawInvitation(gone.invitation.id)).rejects.toMatchObject({ status: 404 });
    await expect(browser(app).register({ displayName: "Cy", invite: gone.code })).rejects.toThrow("incorrect");
    clock.at += 7 * 86_400_000;
    await expect(browser(app).register({ displayName: "Bo", invite: late.code })).rejects.toThrow("incorrect");
    expect(await accounts.count()).toBe(1);
    await expect(alice.drawInvitation(" ")).rejects.toMatchObject({ status: 400 });
  });
});

describe("signing in with a passkey, with the real library", () => {
  it("makes an account, signs out, and in again on the same device", async () => {
    const made: string[] = [];
    const { app, db, accounts } = host({ onNewUser: (id) => void made.push(id) });
    const alice = browser(app);
    expect(await alice.me()).toBeNull();
    expect(await alice.register({ displayName: "  Alice ", deviceLabel: "PC" })).toEqual({ user: { id: "user-1", displayName: "Alice" } });
    expect(made).toEqual(["user-1"]);
    expect(await accounts.count()).toBe(1);
    expect(await alice.me()).toMatchObject({ mode: "passkey", user: { displayName: "Alice" }, passkeys: [{ deviceLabel: "PC", lastUsedAt: null }] });
    await alice.signOut();
    expect(await alice.me()).toBeNull();
    expect(await db.all("SELECT * FROM auth_sessions")).toEqual([]);
    expect(await alice.signIn()).toEqual({ user: { id: "user-1", displayName: "Alice" } });
    expect(await db.first("SELECT counter FROM credentials")).toEqual({ counter: 1 });
    expect(made).toHaveLength(1);
  });

  it("keeps the token out of the store, and the cookies out of scripts and other sites", async () => {
    const { app, db } = host();
    const alice = browser(app);
    await alice.register({ displayName: "Alice" });
    const session = alice.set.find((l) => l.startsWith("troupe_session="))!;
    expect(session).toMatch(/HttpOnly/);
    expect(session).toMatch(/SameSite=Lax/);
    expect(session).not.toMatch(/Secure/);
    expect(alice.set.find((l) => l.startsWith("troupe_challenge="))).toMatch(/Path=\/auth; HttpOnly; SameSite=Strict/);
    expect(await db.all("SELECT token_hash FROM auth_sessions")).toEqual([{ token_hash: await sha256(alice.jar.get("troupe_session")!) }]);
    expect((await alice.call("/auth/me")).headers.get("cache-control")).toBe("no-store");
    const https = host({ origin: "https://troupe.example.org" });
    const bob = browser(https.app, { origin: "https://troupe.example.org", keys: device("https://troupe.example.org") });
    await bob.register({ displayName: "Bob" });
    expect(bob.set.find((l) => l.startsWith("__Host-troupe_session="))).toMatch(/Path=\/; HttpOnly; Secure/);
    expect(bob.set.every((l) => l.startsWith("__Host-") && !/Domain/i.test(l))).toBe(true);
  });

  it("adds a second passkey to the account, for the person still signed in", async () => {
    const { app, accounts } = host();
    const alice = browser(app);
    await alice.register({ displayName: "Alice" });
    await alice.register({ displayName: "ignored", deviceLabel: "Android" });
    expect((await accounts.passkeysOf("user-1")).map((p) => p.deviceLabel)).toEqual([null, "Android"]);
    expect(await accounts.count()).toBe(1);
    // Signed out between the two steps: the passkey would go to an account nobody here holds.
    const options = (await (await alice.post("/auth/register/options", {})).json()) as Json;
    expect(options.excludeCredentials).toHaveLength(2);
    alice.jar.delete("troupe_session");
    expect((await alice.post("/auth/register/verify", { response: {} })).status).toBe(400);
    expect(await accounts.passkeysOf("user-1")).toHaveLength(2);
  });

  it("refuses a passkey made for another site, by a device that did not check its person, or twice", async () => {
    const { app, accounts } = host();
    await expect(browser(app, { keys: device("http://localhost:9999") }).register({ displayName: "Eve" })).rejects.toThrow("n'a pas pu être vérifiée");
    await expect(browser(app, { keys: device(ORIGIN, { verifies: false }) }).register({ displayName: "Eve" })).rejects.toThrow("n'a pas pu être vérifiée");
    expect(await accounts.count()).toBe(0);
    // A passkey the host knows already, whoever brings it (the library's answer is given here).
    const known = host({ lib: { ...webauthn, verifyRegistrationResponse: async () => ({ verified: true, registrationInfo: { credential: { id: "k", publicKey: new Uint8Array([1]), counter: 0 } } }) as never } });
    await browser(known.app).register({ displayName: "Alice" });
    await expect(browser(known.app).register({ displayName: "Mallory" })).rejects.toThrow("déjà enregistrée");
    expect(await known.accounts.count()).toBe(1);
  });

  it("refuses an unknown passkey, another's signature, and a challenge used, ended or never given", async () => {
    const { app, clock, db } = host();
    const alice = browser(app);
    await alice.register({ displayName: "Alice" });
    const stranger = browser(app, { keys: device(ORIGIN) });
    await stranger.keys.create({ publicKey: { user: { id: new ArrayBuffer(1) }, challenge: new ArrayBuffer(8) } });
    await expect(stranger.signIn()).rejects.toThrow("inconnue");
    // Another device's signature under Alice's passkey id.
    const id = ((await db.first("SELECT id FROM credentials")) as { id: string }).id;
    const forged = browser(app, { keys: { create: stranger.keys.create, get: async (o) => ({ ...((await stranger.keys.get(o)) as Json), id, rawId: b64urlToBuf(id) }) } });
    await expect(forged.signIn()).rejects.toThrow("n'a pas pu être vérifiée");
    expect(await forged.me()).toBeNull();

    await alice.post("/auth/login/options", {});
    const used = alice.jar.get("troupe_challenge")!;
    expect((await alice.post("/auth/login/verify", {})).status).toBe(401); // no passkey named, the challenge is gone
    alice.jar.set("troupe_challenge", used);
    expect((await alice.post("/auth/login/verify", {})).status).toBe(400);
    await alice.post("/auth/login/options", {});
    clock.at += 6 * 60_000;
    expect((await alice.post("/auth/login/verify", {})).status).toBe(400);
    expect((await browser(app).post("/auth/login/verify", {})).status).toBe(400);
    expect((await browser(app).post("/auth/register/verify", {})).status).toBe(400);
    // A sign-in's challenge does not make an account.
    await alice.post("/auth/login/options", {});
    expect((await alice.post("/auth/register/verify", { response: {} })).status).toBe(400);
  });

  it("gives a challenge to one request alone", async () => {
    const { accounts } = host();
    const id = await accounts.putChallenge({ challenge: "c", kind: "login", userId: null, displayName: null });
    const both = await Promise.all([accounts.takeChallenge(id, "login"), accounts.takeChallenge(id, "login")]);
    expect(both.filter(Boolean)).toHaveLength(1);
  });

  it("ends a session after thirty days", async () => {
    const { app, clock, db } = host();
    const alice = browser(app);
    await alice.register({ displayName: "Alice" });
    clock.at += 31 * 86_400_000;
    expect(await alice.me()).toBeNull();
    await alice.signIn();
    expect(await db.all("SELECT user_id FROM auth_sessions")).toHaveLength(1); // the ended one is swept
  });
});

describe("the sign-in's routes", () => {
  it("take a write from the page's own origin alone", async () => {
    const { app } = host();
    for (const origin of ["https://evil.example", null]) {
      expect((await browser(app, { origin }).post("/auth/login/options", {})).status).toBe(403);
      expect((await browser(app, { origin }).post("/auth/logout", {})).status).toBe(403);
    }
    const alice = browser(app);
    expect(await (await alice.call("/who", { headers: { origin: ORIGIN } })).json()).toEqual({ user: null, same: true });
    expect(await (await alice.call("/who")).json()).toEqual({ user: null, same: false });
  });

  it("ask the host's code for a new account, never for one more passkey", async () => {
    const { app, accounts } = host({ invite: "rideau" });
    const alice = browser(app);
    expect(await (await alice.call("/auth/mode")).json()).toEqual({ mode: "passkey", invite: true });
    await expect(alice.register({ displayName: "Alice" })).rejects.toThrow("Code d'invitation");
    await expect(alice.register({ displayName: "Alice", invite: "rideaux" })).rejects.toThrow("Code d'invitation");
    await alice.register({ displayName: "Alice", invite: "rideau" });
    await alice.register();
    expect(await accounts.passkeysOf("user-1")).toHaveLength(2);
  });

  it("name what is wrong in a body, in the app's words", async () => {
    const { app } = host({ texts: { name: "a name is needed" } });
    const alice = browser(app);
    for (const displayName of [undefined, "", "   ", "x".repeat(61), 3]) {
      const r = await alice.post("/auth/register/options", { displayName });
      expect([r.status, await r.json()]).toEqual([400, { error: "a name is needed", field: "displayName" }]);
    }
    for (const path of ["register/options", "register/verify", "login/verify"]) {
      for (const body of ["not json", "[]", "null"]) expect(await (await alice.post(`/auth/${path}`, body)).json()).toMatchObject({ field: "body" });
    }
    expect(await (await alice.post("/auth/register/verify", { deviceLabel: "x".repeat(61) })).json()).toMatchObject({ field: "deviceLabel" });
  });

  it("take a lost device's passkey off, and sign the account out everywhere else, never the last one", async () => {
    const { app, accounts } = host();
    const phone = browser(app);
    await phone.register({ displayName: "Alice", deviceLabel: "Android" });
    const pc = browser(app, { keys: phone.keys });
    await pc.signIn();
    await pc.register({ deviceLabel: "PC" });
    const lost = (await pc.me()).passkeys.find((p: Json) => p.deviceLabel === "Android").id;
    const bob = browser(app);
    await bob.register({ displayName: "Bob" });
    await expect(bob.removePasskey(lost)).rejects.toThrow("Clé d'accès inconnue");
    expect(await phone.me()).not.toBeNull();

    expect(await pc.removePasskey(lost)).toEqual({ removed: lost });
    expect([await phone.me(), (await pc.me()).passkeys.length, (await bob.me()).passkeys.length]).toEqual([null, 1, 1]);
    await expect(phone.removePasskey(lost)).rejects.toThrow("Connectez-vous");
    await expect(pc.removePasskey((await pc.me()).passkeys[0].id)).rejects.toThrow("votre seule clé");
    expect(await pc.me()).not.toBeNull();
    const [last] = await accounts.passkeysOf("user-1");
    expect(await accounts.removePasskey("user-1", last!.id, undefined)).toBe(false);
  });

  describe("open nothing for a lost device taken off meanwhile:", () => {
    /** Alice's phone, about to be lost, and her PC. `race.during` runs once, when the server has checked the phone's answer. */
    const losing = async () => {
      const race: { during?: (() => Promise<unknown>) | undefined } = {};
      const then = async <T>(checked: Promise<T>) => {
        const result = await checked;
        const during = race.during;
        race.during = undefined;
        await during?.();
        return result;
      };
      const lib: PasskeyConfig["lib"] = {
        ...webauthn,
        verifyAuthenticationResponse: (o) => then(webauthn.verifyAuthenticationResponse(o)),
        verifyRegistrationResponse: (o) => then(webauthn.verifyRegistrationResponse(o)),
      };
      const all = host({ lib }, ACCOUNTS_MIGRATION, undefined, true);
      const phone = browser(all.app);
      await phone.register({ displayName: "Alice", deviceLabel: "Android" });
      const pc = browser(all.app, { keys: phone.keys });
      await pc.signIn();
      await createSignIn({ fetch: pc.call as typeof fetch, credentials: device(ORIGIN) }).register({ deviceLabel: "PC" });
      const lost = (await pc.me()).passkeys.find((p: Json) => p.deviceLabel === "Android").id;
      const labels = async () => (await pc.me()).passkeys.map((p: Json) => p.deviceLabel);
      return { ...all, race, phone, pc, labels, takeOff: () => pc.removePasskey(lost) };
    };

    it("a sign-in under way", async () => {
      const { race, phone, pc, takeOff, accounts, labels } = await losing();
      await phone.signOut();
      race.during = takeOff;
      await expect(phone.signIn()).rejects.toThrow("Clé d'accès inconnue");
      expect([phone.jar.has("troupe_session"), await phone.me(), (await pc.sessions()).length, await labels()]).toEqual([false, null, 1, ["PC"]]);
      expect((await accounts.events()).map((e) => e.kind).slice(0, 2)).toEqual(["refused-sign-in", "passkey-removed"]);
    });

    it("one more passkey under way, also when its session alone is closed", async () => {
      for (const how of ["passkey", "session"]) {
        const { race, phone, pc, takeOff, accounts, labels } = await losing();
        race.during = how === "passkey" ? takeOff : () => pc.signOutElsewhere();
        await expect(phone.register({ deviceLabel: "Android bis" })).rejects.toThrow("a expiré");
        expect(await labels()).not.toContain("Android bis");
        expect((await accounts.events()).filter((e) => e.kind === "passkey-added")).toHaveLength(1);
      }
    });
  });

  it("forget the cookie when the app says so", async () => {
    const { app } = host();
    const alice = browser(app);
    await alice.register({ displayName: "Alice" });
    await alice.call("/forget", { method: "POST" });
    expect(alice.jar.has("troupe_session")).toBe(false);
  });

  it("refuse a wrong setting at once", () => {
    expect(() => host({ origin: "http://localhost:8860/" })).toThrow("nothing after it");
    expect(() => host({ cookie: "Ma Troupe" })).toThrow("prefix");
  });

  it("work on a store made before the piece, whose sessions are in `sessions`", async () => {
    const { app, db } = host({}, ACCOUNTS_MIGRATION.replaceAll("auth_sessions", "sessions"), "sessions");
    const alice = browser(app);
    await alice.register({ displayName: "Alice" });
    expect(await db.all("SELECT user_id FROM sessions")).toEqual([{ user_id: "user-1" }]);
    await alice.signOut();
    expect(await alice.me()).toBeNull();
  });
});

describe("the page's helper", () => {
  it("carries bytes both ways", () => {
    for (const n of [0, 1, 2, 3, 32]) {
      const token = randomToken(n);
      expect(bufToB64url(b64urlToBuf(token))).toBe(token);
    }
  });

  it("says what went wrong, by the server's words or its status", async () => {
    const broken = createSignIn({ fetch: (async () => new Response("<html>", { status: 502 })) as typeof fetch });
    for (const act of [broken.signIn, broken.signOut, broken.me]) await expect(act()).rejects.toThrow("Le serveur a répondu 502.");
  });

  it("says in the page's words what the device or the network refused, and keeps the refusal's name", async () => {
    const { app } = host();
    const { call } = browser(app);
    const refusing = (name: string, texts = {}) => {
      const no = async () => Promise.reject(new DOMException("The operation...", name));
      return createSignIn({ fetch: call as typeof fetch, credentials: { create: no, get: no }, texts });
    };
    for (const name of ["NotAllowedError", "InvalidStateError", "NotSupportedError", "SecurityError", "OperationError"] as const) {
      await expect(refusing(name).signIn()).rejects.toMatchObject({ name, message: PASSKEY_TEXTS[name], cause: { name } });
    }
    await expect(refusing("DataError").register({ displayName: "Alice" })).rejects.toMatchObject({ name: "DataError", message: PASSKEY_TEXTS.other });
    await expect(refusing("NotAllowedError", { NotAllowedError: "Closed." }).signIn()).rejects.toThrow("Closed.");
    const offline = createSignIn({ fetch: async () => Promise.reject(new TypeError("Failed to fetch")) });
    for (const act of [offline.signIn, offline.signOut, offline.me]) await expect(act()).rejects.toMatchObject({ name: "NetworkError", message: PASSKEY_TEXTS.offline });
    const flooded = createSignIn({ fetch: async () => Response.json({ error: "too many requests" }, { status: 429 }) });
    await expect(flooded.signIn()).rejects.toThrow(PASSKEY_TEXTS.tooMany);
  });

  it("tells the device to forget the passkey a sign-up was refused for, and no other", async () => {
    const { app, clock } = host();
    const forgotten: unknown[] = [];
    let late = 0;
    let down = false;
    const alice = browser(app);
    const page = createSignIn({
      credentials: alice.keys,
      signal: (k) => void forgotten.push(k),
      fetch: (async (path: string, init: RequestInit) => {
        if (path.endsWith("/verify")) {
          clock.at += late;
          if (down) throw new TypeError("Failed to fetch");
        }
        return alice.call(path, init);
      }) as typeof fetch,
    });
    late = 6 * 60_000;
    await expect(page.register({ displayName: "Alice" })).rejects.toThrow("a expiré");
    expect(forgotten).toEqual([{ rpId: "localhost", credentialId: expect.stringMatching(/^[\w-]{22}$/) }]);
    // A key the server does not know may be another app's of this host name; an answer that never came may have been a yes.
    late = 0;
    await expect(page.signIn()).rejects.toThrow("inconnue");
    down = true;
    await expect(page.register({ displayName: "Alice" })).rejects.toThrow("ne répond pas");
    expect(forgotten).toHaveLength(1);
  });

  it("says the same to someone it calls « tu »", async () => {
    expect(Object.keys(PASSKEY_TEXTS_TU)).toEqual(Object.keys(PASSKEY_TEXTS));
    // No « vous » left: neither the word, nor its verbs.
    for (const said of Object.values(PASSKEY_TEXTS_TU)) expect(said).not.toMatch(/\b(vous|votre|vos)\b|ez\b/i);
    const refusing = createSignIn({ texts: PASSKEY_TEXTS_TU, fetch: async () => new Response("{}", { status: 429 }) });
    await expect(refusing.signIn()).rejects.toThrow("Attends une minute");
    // A page that says « passkey » never says « clé d'accès », in one tone or the other.
    for (const said of [PASSKEY_TEXTS, PASSKEY_TEXTS_TU].flatMap((t) => Object.values(saysPasskey(t)))) expect(said).not.toContain("d'accès");
    expect(saysPasskey(PASSKEY_TEXTS_TU).InvalidStateError).toBe("Cet appareil a déjà une passkey pour ce compte.");
  });

  it("warns inside another app's browser, not in a real one or an installed page", () => {
    const iPhone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    const android = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36";
    expect([`${iPhone} Mobile/15E148 Instagram 400.0`, `${iPhone} Mobile/15E148`, android.replace("Pixel 9", "Pixel 9; wv"), `${android} [FB_IAB/FB4A;FBAV/500]`].map((ua) => inAppBrowser(ua, false))).toEqual([true, true, true, true]);
    expect([`${iPhone} Version/26.0 Mobile/15E148 Safari/604.1`, `${iPhone} CriOS/143.0 Mobile/15E148 Safari/604.1`, android].map((ua) => inAppBrowser(ua, false))).toEqual([false, false, false]);
    expect(inAppBrowser(`${iPhone} Mobile/15E148`, true)).toBe(false);
    vi.stubGlobal("navigator", { userAgent: `${iPhone} Mobile/15E148` });
    expect(passkeyAdvice()).toBe(PASSKEY_TEXTS.inApp);
    vi.stubGlobal("navigator", { userAgent: android });
    expect(passkeyAdvice()).toBe(PASSKEY_TEXTS.unavailable);
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("PublicKeyCredential", class {});
    expect(passkeyAdvice()).toBeNull();
  });

  it("uses the page's own fetch and credentials", async () => {
    const { app } = host();
    const alice = browser(app);
    vi.stubGlobal("fetch", alice.call);
    vi.stubGlobal("navigator", { credentials: alice.keys, userAgent: "Mozilla/5.0 (Windows NT 10.0)" });
    const page = createSignIn();
    expect(await page.register({ displayName: "Alice", deviceLabel: deviceLabel() })).toMatchObject({ user: { displayName: "Alice" } });
    expect(await page.me()).toMatchObject({ passkeys: [{ deviceLabel: "PC Windows" }] });
  });

  it("names the device, and knows whether passkeys work here", () => {
    const ua = { "iPhone; CPU": "iPhone / iPad", "Linux; Android 16": "Android", "Mac OS X": "Mac", "Windows NT": "PC Windows", "X11; Linux": "Linux", other: "Appareil" };
    for (const [agent, name] of Object.entries(ua)) expect(deviceLabel(agent)).toBe(name);
    expect(deviceLabel("Macintosh; Intel Mac OS X", undefined, 5)).toBe("iPhone / iPad");
    expect(passkeysAvailable()).toBe(false);
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("PublicKeyCredential", class {});
    expect(passkeysAvailable()).toBe(true);
  });
});

describe("the open sessions", () => {
  it("are listed to their person alone, the one that asks marked, and closed one by one", async () => {
    const { app, clock } = host();
    const pc = browser(app);
    await pc.register({ displayName: "Alice" });
    clock.at += 60_000;
    const phone = browser(app, { keys: pc.keys });
    await phone.signIn();
    const bob = browser(app);
    await bob.register({ displayName: "Bob" });

    const seen = await phone.sessions();
    expect(seen).toEqual([
      { id: expect.any(String), device: null, createdAt: "2026-12-25T10:01:00.000Z", expiresAt: expect.any(String), current: true },
      { id: expect.any(String), device: null, createdAt: "2026-12-25T10:00:00.000Z", expiresAt: expect.any(String), current: false },
    ]);
    // Bob names Alice's session: nothing is his to close.
    await expect(bob.closeSession(seen[1].id)).rejects.toMatchObject({ status: 404 });
    expect(await pc.me()).not.toBeNull();
    expect(await phone.closeSession(seen[1].id)).toEqual({ closed: seen[1].id });
    expect(await pc.me()).toBeNull();
    expect(await phone.sessions()).toHaveLength(1);
    await expect(phone.closeSession(seen[1].id)).rejects.toThrow("n'existe plus");
    for (const id of [undefined, "", "%", 3]) expect((await phone.post("/auth/sessions/close", { id })).status).toBe(404);
  });

  it("are not for someone signed out, and leave the ended ones out", async () => {
    const { app, clock } = host();
    const a = browser(app);
    await a.register({ displayName: "Alice" });
    clock.at += 20 * 86_400_000;
    const again = browser(app, { keys: a.keys });
    await again.signIn();
    clock.at += 11 * 86_400_000;
    expect(await again.sessions()).toHaveLength(1);
    await expect(browser(app).sessions()).rejects.toMatchObject({ status: 401 });
    expect((await browser(app).post("/auth/sessions/close", { id: "x" })).status).toBe(401);
    expect((await browser(app).call("/auth/events")).status).toBe(401);
  });
});

describe("the trace of sign-ins and refusals", () => {
  const ANDROID = "Mozilla/5.0 (Linux; Android 17; Pixel) AppleWebKit/537.36 Chrome/159.0 Mobile Safari/537.36";

  it("is off by default: nothing asked of a table the app has not", async () => {
    const { app, accounts } = host();
    const a = browser(app);
    await a.register({ displayName: "Alice" });
    expect(await (await a.call("/auth/events")).json()).toEqual({ events: [] });
    expect(await accounts.events()).toEqual([]);
  });

  it("tells the owner once of an unusual hour of refusals, and at once of a client stopped", async () => {
    const { db } = host(undefined, undefined, undefined, true);
    const clock = { at: Date.parse("2027-01-01T10:00:00Z") };
    const told: number[] = [];
    const watched = () => new Accounts(db, { trace: true, now: () => new Date(clock.at), alarm: { max: 3, tell: (n) => { told.push(n); throw new Error("no way out"); } } });
    // Two copies of the app, one trace.
    const [a, b] = [watched(), watched()];
    await a.note("refused-sign-in");
    clock.at += 3_600_000;
    for (const copy of [a, b]) await copy.note("refused-invite");
    expect(told).toEqual([]); // the first is an hour old
    for (const copy of [a, b, a]) await copy.note("refused-sign-in");
    expect(told).toEqual([3]);
    clock.at += 7 * 3_600_000;
    await b.note("sign-in");
    expect(told).toEqual([3]);
    await b.note("refused-too-many");
    expect(told).toEqual([3, 1]);
    expect((await a.events()).filter((e) => e.kind === "alarm")).toHaveLength(2);
    expect(() => new Accounts(db, { alarm: { tell: () => undefined } })).toThrow(/trace/);
    expect(() => new Accounts(db, { trace: true, alarm: { max: 501, tell: () => undefined } })).toThrow(/500/);
  });

  it("notes who comes in, what is refused and what is closed, with no name, code or address", async () => {
    const { app, db, accounts } = host({ invite: "open-sesame" }, undefined, undefined, true);
    const a = browser(app);
    await expect(a.register({ displayName: "Mallory", invite: "wrong-code" })).rejects.toThrow();
    await a.register({ displayName: "Alice", invite: "open-sesame" });
    await a.register({ deviceLabel: "PC" }).catch(() => undefined);
    await a.signOut();
    await expect(browser(app).post("/auth/login/options", {}).then(() => browser(app, { origin: "https://evil.example" }).post("/auth/logout", {}))).resolves.toMatchObject({ status: 403 });
    const other = browser(app, { keys: a.keys });
    await other.signIn();
    const options = await other.post("/auth/login/options", {});
    expect(options.status).toBe(200);
    expect((await other.post("/auth/login/verify", { response: { id: "nobody" } })).status).toBe(401);
    const kinds = (await accounts.events()).map((e) => e.kind).reverse();
    expect(kinds.filter((k) => k !== "passkey-added")).toEqual(["refused-invite", "sign-up", "sign-out", "refused-origin", "sign-in", "refused-sign-in"]);
    const kept = JSON.stringify(await db.all("SELECT * FROM auth_events"));
    for (const secret of ["Alice", "Mallory", "wrong-code", "open-sesame", "evil.example", other.jar.get("troupe_session")!]) expect(kept).not.toContain(secret);
    // A person sees their own events, never the refusals that name nobody.
    const own = (await (await other.call("/auth/events")).json()) as { events: Json[] };
    expect(own.events.every((e) => !String(e.kind).startsWith("refused"))).toBe(true);
    expect(Object.keys(own.events[0]!)).toEqual(["at", "kind", "device"]);
  });

  it("names the device of a session in the list", async () => {
    const { app } = host({}, undefined, undefined, true);
    const a = browser(app);
    await a.register({ displayName: "Alice" });
    const phone = browser(app, { keys: a.keys });
    const plain = phone.call;
    const onPhone = createSignIn({ credentials: a.keys, fetch: ((p: string, i: RequestInit = {}) => plain(p, { ...i, headers: { ...(i.headers as Record<string, string>), "user-agent": ANDROID } })) as typeof fetch });
    await onPhone.signIn();
    expect((await a.sessions()).map((s: { device: string | null }) => s.device).sort()).toEqual(["Android", null]);
  });

  it("forgets after 90 days, keeps the last refusals only, and goes with the account", async () => {
    const { app, db, accounts, clock } = host({}, undefined, undefined, true);
    const a = browser(app);
    await a.register({ displayName: "Alice" });
    for (let i = 0; i < TRACE_REFUSALS + 5; i++) await accounts.note("refused-sign-in");
    const count = async () => (await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM auth_events"))!.n;
    expect(await count()).toBe(TRACE_REFUSALS + 1);
    await db.run("DELETE FROM users");
    expect(await count()).toBe(TRACE_REFUSALS);
    clock.at += 91 * 86_400_000;
    await accounts.note("refused-origin");
    expect(await count()).toBe(1);
  });
});
