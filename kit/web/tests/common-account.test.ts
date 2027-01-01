import * as webauthn from "@simplewebauthn/server";
import { Hono } from "hono";
import * as oauth from "oauth4webapi";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAccess, ACCESS_MIGRATION } from "../src/access/index.ts";
import { COMMON_ACCOUNT_MIGRATION, commonAccount, type CommonProvider } from "../src/accounts/common.ts";
import { Accounts, ACCOUNTS_MIGRATION, Invitations, INVITATIONS_MIGRATION, SIGN_IN_TRACE_MIGRATION, passkeyAuth, type PasskeyConfig } from "../src/accounts/index.ts";
import { COMMON_OUTCOME_TEXTS, createCommonAccount } from "../src/client/common-account.js";
import { createSignIn } from "../src/client/passkey.js";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";
import { device } from "./passkey-device.ts";

const ORIGIN = "http://localhost:8860";
const ISSUER = "https://comptes.example.org";
const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

/** An OpenID Connect provider with real signed tokens: it checks the redirect address, the code, its verifier and the secret. */
function provider(issuer = ISSUER, clock: { at: number }) {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const codes = new Map<string, { sub: string; name?: string; challenge: string; nonce: string; redirect: string }>();
  const p = { up: true, secret: undefined as string | undefined, claims: {} as Record<string, unknown>, asked: 0 };
  const fetch_ = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    p.asked++;
    if (!p.up) throw new TypeError("fetch failed");
    const url = new URL(String(input));
    if (url.pathname === "/.well-known/openid-configuration")
      return Response.json({ issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, id_token_signing_alg_values_supported: ["RS256"] });
    const form = new URLSearchParams(String(init?.body));
    const code = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    const proof = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (!code || proof !== code.challenge || form.get("redirect_uri") !== code.redirect || (p.secret && form.get("client_secret") !== p.secret)) return Response.json({ error: "invalid_grant" }, { status: 400 });
    const at = Math.floor(clock.at / 1000);
    const body = `${b64({ alg: "RS256" })}.${b64({ iss: issuer, aud: "troupe", sub: code.sub, name: code.name, nonce: code.nonce, iat: at, exp: at + 300, ...p.claims })}`;
    return Response.json({ access_token: "a", token_type: "Bearer", id_token: `${body}.${sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")}` });
  };
  /** The person says yes at the provider: the address it sends them back to. */
  const accept = (to: string, who: { sub: string; name?: string }) => {
    const q = new URL(to).searchParams;
    const code = `code-${codes.size}-${who.sub}-${q.get("state")}`;
    codes.set(code, { ...who, challenge: q.get("code_challenge")!, nonce: q.get("nonce")!, redirect: q.get("redirect_uri")! });
    return `${q.get("redirect_uri")}?code=${encodeURIComponent(code)}&state=${q.get("state")}`;
  };
  return Object.assign(p, { fetch: fetch_ as typeof fetch, accept });
}

function host(cfg: Partial<PasskeyConfig> = {}) {
  const raw = openSqlite(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  raw.exec(ACCOUNTS_MIGRATION + SIGN_IN_TRACE_MIGRATION + COMMON_ACCOUNT_MIGRATION + ACCESS_MIGRATION);
  const db = sqliteDb(raw);
  const clock = { at: Date.now() };
  const now = () => new Date(clock.at);
  const accounts = new Accounts(db, { now, trace: true });
  let u = 0;
  const signIn = passkeyAuth(accounts, { origin: ORIGIN, name: "Troupe", cookie: "troupe", lib: webauthn, newUserId: () => `user-${++u}`, ...cfg });
  const idp = provider(ISSUER, clock);
  const setting = { value: { issuer: ISSUER, clientId: "troupe", name: "Mon compte" } as CommonProvider | null };
  const common = commonAccount(accounts, signIn, { db, lib: oauth, provider: () => setting.value, now, fetch: idp.fetch });
  const app = new Hono();
  app.route("/", signIn.routes);
  app.route("/", common.routes);
  return { app, db, accounts, clock, idp, setting, common, access: createAccess({ db, now }) };
}
type Host = ReturnType<typeof host>;

function browser(h: Host) {
  const jar = new Map<string, string>();
  const set: string[] = [];
  let gone = "";
  const call = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    if (init.method === "POST" && !headers.has("origin")) headers.set("origin", ORIGIN);
    const res = await h.app.request(path, { ...init, headers });
    for (const line of res.headers.getSetCookie()) {
      set.push(line);
      const [name = "", value = ""] = line.split(";")[0]!.split("=");
      if (value && !/max-age=0/i.test(line)) jar.set(name, value);
      else jar.delete(name);
    }
    return res;
  };
  const signIn = createSignIn({ fetch: call as typeof fetch, credentials: device(ORIGIN) });
  const common = createCommonAccount({ fetch: call as typeof fetch, go: (url) => void (gone = url) });
  /** Comes back from the provider: the outcome in the page's address. */
  const land = async (url: string) => new URL((await call(url)).headers.get("location")!, ORIGIN).searchParams.get("common");
  const trip = async (purpose: "sign-in" | "sign-up" | "join", who: { sub: string; name?: string }, more = {}) => {
    await common.start(purpose, more);
    return land(h.idp.accept(gone, who));
  };
  return { jar, set, call, signIn, common, land, trip, gone: () => gone };
}
const ALICE = { sub: "p-alice", name: "Alice" };
afterEach(() => vi.unstubAllGlobals());

describe("a common account, one more way into an account of the app", () => {
  it("joins, opens the same account elsewhere, and leaves: the account, its data and its role never move", async () => {
    const h = host();
    const a = browser(h);
    await a.signIn.register({ displayName: "Alice" });
    await h.access.found("troupe-1", { userId: "user-1", name: "Alice" });
    const before = [await h.db.all("SELECT * FROM users"), await h.db.all("SELECT * FROM memberships")];
    expect(await a.common.state()).toEqual({ available: true, name: "Mon compte", joined: false, ownKey: true });
    expect(await a.trip("join", ALICE)).toBe("joined");
    expect(await a.common.state()).toMatchObject({ joined: true, ownKey: true });

    const phone = browser(h);
    expect(await phone.trip("sign-in", { sub: "p-alice", name: "Another name" })).toBe("signed-in");
    expect((await phone.signIn.me()).user).toEqual({ id: "user-1", displayName: "Alice" });

    await a.common.leave();
    expect(await a.common.state()).toMatchObject({ joined: false });
    expect(await browser(h).trip("sign-in", ALICE)).toBe("unknown");
    await a.signIn.signOut();
    expect((await a.signIn.signIn()).user.id).toBe("user-1");
    expect([await h.db.all("SELECT * FROM users"), await h.db.all("SELECT * FROM memberships")]).toEqual(before);
    await a.common.leave(); // nothing left to take off: no error
  });

  it("makes an account from it, which cannot be left before the app has a passkey of its own", async () => {
    const made: string[] = [];
    const h = host({ onNewUser: (id) => void made.push(id) });
    const a = browser(h);
    expect(await a.trip("sign-up", ALICE)).toBe("signed-up");
    expect(made).toEqual(["user-1"]);
    expect(await a.common.state()).toMatchObject({ joined: true, ownKey: false });
    expect(await h.common.withoutOwnKey()).toEqual([{ id: "user-1", displayName: "Alice" }]);
    await expect(a.common.leave()).rejects.toMatchObject({ status: 409, message: expect.stringContaining("clé d'accès") });
    expect(await a.common.state()).toMatchObject({ joined: true });
    await a.signIn.register();
    expect(await h.common.withoutOwnKey()).toEqual([]);
    await a.common.leave();
    await a.signIn.signOut();
    expect((await a.signIn.signIn()).user).toEqual({ id: "user-1", displayName: "Alice" });
  });

  it("signs up under the name typed here, and signs in when the account exists already", async () => {
    const h = host();
    expect(await browser(h).trip("sign-up", { sub: "p-bo" }, { displayName: " Bo " })).toBe("signed-up");
    expect(await h.accounts.displayName("user-1")).toBe("Bo");
    expect(await browser(h).trip("sign-up", { sub: "p-bo" })).toBe("signed-in");
    expect(await h.accounts.count()).toBe(1);
    expect(await browser(h).trip("sign-up", { sub: "p-nameless" })).toBe("failed");
    await expect(browser(h).common.start("sign-up", { displayName: "x".repeat(61) })).rejects.toMatchObject({ status: 400 });
  });

  it("never merges two accounts, whatever their names", async () => {
    const h = host();
    const [a, b] = [browser(h), browser(h)];
    await a.signIn.register({ displayName: "Alice" });
    await b.signIn.register({ displayName: "Alice" });
    expect(await a.trip("join", ALICE)).toBe("joined");
    expect(await a.trip("join", ALICE)).toBe("joined");
    expect(await b.trip("join", ALICE)).toBe("taken");
    expect(await a.trip("join", { sub: "p-other" })).toBe("taken");
    expect(await h.db.all("SELECT subject, user_id FROM common_accounts")).toEqual([{ subject: "p-alice", user_id: "user-1" }]);
    expect(await browser(h).trip("sign-in", { sub: "p-new", name: "Alice" })).toBe("unknown");
  });

  it("asks the host's code for a new account, never to join", async () => {
    const h = host({ invite: "sesame" });
    const a = browser(h);
    await expect(a.common.start("sign-up")).rejects.toMatchObject({ status: 403 });
    await expect(a.common.start("sign-up", { invite: "no" })).rejects.toMatchObject({ status: 403 });
    expect((await h.accounts.events()).map((e) => e.kind)).toEqual(["refused-invite", "refused-invite"]);
    expect(await a.trip("sign-up", ALICE, { invite: "sesame" })).toBe("signed-up");
    await a.signIn.register();
  });
});

describe("the round trip", () => {
  it("is used once, by the browser that began it, within five minutes", async () => {
    const h = host();
    const a = browser(h);
    await a.common.start("sign-up");
    const back = h.idp.accept(a.gone(), ALICE);
    expect(await browser(h).land(back)).toBe("ended");
    expect(await a.land(back)).toBe("signed-up");
    expect(await a.land(back)).toBe("ended");
    await a.common.start("sign-in");
    const late = h.idp.accept(a.gone(), ALICE);
    h.clock.at += 5 * 60_000 + 1;
    expect(await a.land(late)).toBe("ended");
    const line = a.set.find((l) => l.startsWith("troupe_common="))!;
    expect(line).toMatch(/Path=\/auth\/common; HttpOnly; SameSite=Lax/);
    expect(await h.db.first("SELECT id_hash FROM common_account_trips WHERE id_hash = ?", [line.split(/[=;]/)[1]!])).toBeNull();
  });

  it("joins only for the person who asked, still signed in", async () => {
    const h = host();
    const a = browser(h);
    await expect(a.common.start("join")).rejects.toMatchObject({ status: 401 });
    await a.signIn.register({ displayName: "Alice" });
    await a.common.start("join");
    const back = h.idp.accept(a.gone(), ALICE);
    await a.signIn.signOut();
    await a.signIn.register({ displayName: "Bo" });
    expect(await a.land(back)).toBe("ended");
    expect(await h.db.all("SELECT * FROM common_accounts")).toEqual([]);
  });

  it("refuses another state, another nonce, another audience, another issuer and a person who says no", async () => {
    const h = host();
    const a = browser(h);
    const back = async (change: (u: URL) => void) => {
      await a.common.start("sign-up");
      const u = new URL(h.idp.accept(a.gone(), ALICE));
      change(u);
      return a.land(u.href);
    };
    expect(await back((u) => u.searchParams.set("state", "other"))).toBe("failed");
    for (const claims of [{ nonce: "other" }, { aud: "another-app" }, { iss: "https://evil.example" }, { exp: 1 }]) {
      h.idp.claims = claims;
      expect(await back(() => undefined)).toBe("failed");
    }
    h.idp.claims = {};
    const no = (u: URL) => (u.searchParams.delete("code"), u.searchParams.set("error", "access_denied"));
    expect(await back(no)).toBe("cancelled");
    expect(await back((u) => (no(u), u.searchParams.set("state", "other")))).toBe("failed");
    expect(await h.accounts.count()).toBe(0);
  });

  it("gives the client's secret when it has one", async () => {
    const h = host();
    h.idp.secret = "s3cret";
    expect(await browser(h).trip("sign-up", ALICE)).toBe("failed");
    h.setting.value = { ...h.setting.value!, clientSecret: "s3cret" };
    expect(await browser(h).trip("sign-up", ALICE)).toBe("signed-up");
  });
});

describe("the host's setting", () => {
  it("is off without a provider: nothing is asked of anybody, and the passkey works", async () => {
    const h = host();
    h.setting.value = null;
    const a = browser(h);
    await a.signIn.register({ displayName: "Alice" });
    expect(await a.common.state()).toEqual({ available: false, joined: false, ownKey: true });
    await expect(a.common.start("join")).rejects.toMatchObject({ status: 404 });
    expect(h.idp.asked).toBe(0);
  });

  it("applies at the next request: turned off while a person is away, then on again", async () => {
    const h = host();
    const a = browser(h);
    await a.signIn.register({ displayName: "Alice" });
    await a.trip("join", ALICE);
    await a.common.start("sign-in");
    const back = h.idp.accept(a.gone(), ALICE);
    const was = h.setting.value;
    h.setting.value = null;
    expect(await a.land(back)).toBe("ended");
    expect((await a.signIn.me()).user.id).toBe("user-1");
    h.setting.value = was;
    expect(await browser(h).trip("sign-in", ALICE)).toBe("signed-in");
    h.setting.value = null;
    await a.common.leave(); // a person may leave after the host turned it off
    expect(await h.db.all("SELECT * FROM common_accounts")).toEqual([]);
  });

  it("a provider that does not answer says so, and a passkey still opens the app", async () => {
    const h = host();
    const a = browser(h);
    await a.signIn.register({ displayName: "Alice" });
    await a.common.start("join");
    const back = h.idp.accept(a.gone(), ALICE);
    h.idp.up = false;
    await expect(a.common.start("sign-in")).rejects.toMatchObject({ status: 502, message: expect.stringContaining("ne répond pas") });
    expect(await a.land(back)).toBe("failed");
    await a.signIn.signOut();
    expect((await a.signIn.signIn()).user.id).toBe("user-1");
  });

  it("takes http for a provider on this computer alone", async () => {
    const { db, accounts } = host();
    const signIn = passkeyAuth(accounts, { origin: ORIGIN, name: "T", cookie: "troupe", lib: webauthn });
    for (const [issuer, status] of [["http://127.0.0.1:5556", 200], ["http://comptes.example.org", 502]] as const) {
      const idp = provider(issuer, { at: Date.now() });
      const { routes } = commonAccount(accounts, signIn, { db, lib: oauth, provider: () => ({ issuer, clientId: "troupe", name: "C" }), fetch: idp.fetch });
      const res = await routes.request("/auth/common/start", { method: "POST", headers: { origin: ORIGIN }, body: '{"purpose":"sign-in"}' });
      expect(res.status).toBe(status);
    }
    expect(() => commonAccount(accounts, signIn, { db, lib: oauth, provider: () => null, back: "//evil.example" })).toThrow(/path/);
  });

  it("refuses a write from another site, and a purpose it does not know", async () => {
    const h = host();
    const a = browser(h);
    for (const path of ["/auth/common/start", "/auth/common/leave"]) expect((await a.call(path, { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" })).status).toBe(403);
    expect((await a.call("/auth/common/leave", { method: "POST" })).status).toBe(401);
    expect((await a.call("/auth/common/start", { method: "POST", body: "[]" })).status).toBe(400);
    await expect(a.common.start("merge" as never)).rejects.toMatchObject({ status: 400 });
  });

  it("an account erased takes its common account with it", async () => {
    const h = host();
    await browser(h).trip("sign-up", ALICE);
    await h.db.run("DELETE FROM users WHERE id = 'user-1'");
    expect(await browser(h).trip("sign-in", ALICE)).toBe("unknown");
  });
});

describe("the page's helper", () => {
  it("says what the round trip gave once, and takes it off the address", () => {
    const seen: string[] = [];
    const at = (href: string) => createCommonAccount({ location: { href }, replace: (u) => void seen.push(u) }).outcome();
    expect(at(`${ORIGIN}/?a=1&common=joined#x`)).toEqual({ code: "joined", text: COMMON_OUTCOME_TEXTS.joined });
    expect(seen).toEqual(["/?a=1#x"]);
    expect(at(`${ORIGIN}/`)).toBeNull();
    expect(at(`${ORIGIN}/?common=constructor`)).toBeNull();
  });

  it("uses the browser's own means by default", async () => {
    const assign = vi.fn();
    const replaceState = vi.fn();
    vi.stubGlobal("location", { href: `${ORIGIN}/?common=ended`, assign });
    vi.stubGlobal("history", { state: null, replaceState });
    vi.stubGlobal("fetch", async () => Response.json({ url: "https://comptes.example.org/auth" }));
    expect(createCommonAccount().outcome()?.code).toBe("ended");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/");
    await createCommonAccount().start("sign-in");
    expect(assign).toHaveBeenCalledWith("https://comptes.example.org/auth");
    vi.stubGlobal("fetch", async () => new Response("no", { status: 500 }));
    await expect(createCommonAccount().state()).rejects.toThrow("500");
  });
});

it("uses an invitation up by the common account too", async () => {
  const raw = openSqlite(":memory:");
  raw.exec(INVITATIONS_MIGRATION);
  const invitations = new Invitations(sqliteDb(raw));
  const h = host({ invitations });
  const { code } = await invitations.draw("Alice");
  const a = browser(h);
  await expect(a.common.start("sign-up", { invite: "no" })).rejects.toMatchObject({ status: 403 });
  expect(await a.trip("sign-up", ALICE, { invite: code })).toBe("signed-up");
  expect(await invitations.list()).toEqual([]);
  await expect(browser(h).common.start("sign-up", { invite: code })).rejects.toMatchObject({ status: 403 });
});
