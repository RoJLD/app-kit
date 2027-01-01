// An app opened to others while it runs: one server, never restarted, over a real store, its page's helpers and the real
// @simplewebauthn/server.
import * as webauthn from "@simplewebauthn/server";
import { Hono } from "hono";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ACCOUNTS_MIGRATION, SESSION_CARE_MIGRATION, SIGN_IN_TRACE_MIGRATION } from "../src/accounts/index.ts";
import { createOpeningClient } from "../src/client/opening.js";
import { createSignIn } from "../src/client/passkey.js";
import { createOpening, OPENING_MIGRATION, OPENING_TEXTS, openingStore, publicOrigin, type OpeningOptions } from "../src/opening/index.ts";
import { buildServer } from "../src/server/node.ts";
import type { SqlValue } from "../src/store/db.ts";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";
import { device } from "./passkey-device.ts";

const PORT = 8830;
const HERE = `http://127.0.0.1:${PORT}`;
const OUT = "https://pc.example.ts.net";
const web = mkdtempSync(join(tmpdir(), "web-kit-opening-"));
writeFileSync(join(web, "index.html"), "<!doctype html><title>Garden</title>");
afterAll(() => rmSync(web, { recursive: true, force: true }));

function garden(more: Partial<OpeningOptions> = {}, limited = false) {
  const raw = openSqlite(":memory:");
  raw.exec(ACCOUNTS_MIGRATION + SIGN_IN_TRACE_MIGRATION + SESSION_CARE_MIGRATION + OPENING_MIGRATION + "CREATE TABLE notes (user_id TEXT NOT NULL, text TEXT NOT NULL);");
  const db = sqliteDb(raw);
  const clock = { at: Date.now() };
  const opening = createOpening({ db, port: PORT, name: "Garden", cookie: "garden", lib: webauthn, now: () => new Date(clock.at), ...more });
  const app = new Hono();
  app.route("/", opening.routes);
  app.use("/api/*", opening.guard);
  app.get("/api/notes", async (c) => c.json(await db.all("SELECT text FROM notes WHERE user_id = ?", [(await opening.userOf(c))!])));
  app.get("/api/who", (c) => c.json(opening.personOf(c.req.raw)));
  app.get("/who", (c) => c.json(opening.personOf(c.req.raw)));
  app.post("/api/notes", async (c) => {
    await db.run("INSERT INTO notes VALUES (?, ?)", [(await opening.userOf(c))!, ((await c.req.json()) as { text: string }).text]);
    return c.body(null, 204);
  });
  const server = buildServer({ routes: app, port: PORT, webRoot: web, admit: opening.admit, authLimit: limited && { onBlocked: () => opening.accounts.note("refused-too-many") } });
  return { db, clock, opening, server };
}
type Garden = ReturnType<typeof garden>;

/** A browser at one address; `carried`: through the proxy, which says so. */
function browser(g: Garden, at: string, carried = at === OUT) {
  let cookie = "";
  const call = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("host", new URL(at).host);
    if (carried) headers.set("x-forwarded-for", "203.0.113.7");
    if (cookie) headers.set("cookie", cookie);
    if (init.method === "POST" && !headers.has("origin")) headers.set("origin", at);
    const res = await g.server.fetch(new Request(`${HERE}${path}`, { ...init, headers }));
    for (const line of res.headers.getSetCookie()) if (/^(__Host-)?garden_(session|challenge)=/.test(line)) {
      const [name] = line.split("=");
      cookie = [...cookie.split("; ").filter((c) => c && !c.startsWith(`${name}=`)), ...(/max-age=0/i.test(line) ? [] : [line.split(";")[0]!])].join("; ");
    }
    return res;
  };
  const location = { hash: "", pathname: "/", search: "" };
  const shown: string[] = [];
  const opening = createOpeningClient({ fetch: call as typeof fetch, location, replace: (u) => shown.push(u) });
  return {
    call, opening, shown,
    signIn: createSignIn({ fetch: call as typeof fetch, credentials: device(at) }),
    follow: (link: string) => ((location.hash = new URL(link).hash), opening.enter()),
    notes: async () => { const r = await call("/api/notes"); return r.ok ? ((await r.json()) as { text: string }[]).map((n) => n.text) : r.status; },
    write: (text: string) => call("/api/notes", { method: "POST", body: JSON.stringify({ text }) }),
  };
}

/** Opened by its owner, who came in at the new address and made a passkey there. */
async function opened(more: Partial<OpeningOptions> = {}) {
  const g = garden(more);
  const pc = browser(g, HERE);
  await pc.write("tomatoes");
  const { link } = await pc.opening.set("private", { origin: OUT, name: "Alice" });
  const alice = browser(g, OUT);
  await alice.follow(link!);
  await alice.signIn.register({});
  return { ...g, g, pc, alice };
}

describe("an app opened while it runs", () => {
  it("answers this computer alone at first, with no sign-in", async () => {
    const g = garden();
    const pc = browser(g, HERE);
    await pc.write("tomatoes");
    expect(await pc.notes()).toEqual(["tomatoes"]);
    expect(await pc.opening.state()).toEqual({ level: "me", origin: null, owner: true, people: [] });
    expect(await (await pc.call("/auth/mode")).json()).toEqual({ mode: "local" });
    expect((await pc.call("/auth/login/options", { method: "POST" })).status).toBe(409);
    expect((await browser(g, OUT).call("/")).status).toBe(403);
    expect(await browser(g, HERE).opening.enter()).toBeNull();
  });

  it("opens at once, keeps the data already here for its owner, and asks everybody to sign in", async () => {
    const { pc, alice, g } = await opened();
    expect(await alice.notes()).toEqual(["tomatoes"]);
    // A piece that has the request alone knows the person after the guard, nobody without it.
    expect([await (await alice.call("/api/who")).json(), await (await alice.call("/who")).json()]).toEqual(["local", null]);
    expect(await alice.opening.state()).toEqual({ level: "private", origin: OUT, owner: true, people: [{ id: "local", name: "Alice", owner: true, ready: true }] });
    // The page itself is served, the data is not: on this computer too.
    expect((await browser(g, OUT).call("/")).status).toBe(200);
    expect(await browser(g, OUT).notes()).toBe(401);
    const other = browser(g, HERE);
    expect(await other.notes()).toBe(401);
    expect(await other.opening.state()).toEqual({ level: "private", origin: OUT, owner: false });
    // The page that opened it goes on without a stop.
    expect(await pc.notes()).toEqual(["tomatoes"]);
    // Later, by the passkey alone.
    await alice.call("/auth/logout", { method: "POST" });
    expect(await alice.notes()).toBe(401);
    await alice.signIn.signIn();
    expect(await alice.notes()).toEqual(["tomatoes"]);
  });

  it("closes at once, keeps accounts and data, and opens again where it was", async () => {
    const { pc, alice, g } = await opened();
    const { link } = await alice.opening.invite("Bo");
    expect(await alice.opening.set("me")).toEqual({ level: "me", origin: OUT });
    expect((await alice.call("/")).status).toBe(403);
    expect(await pc.notes()).toEqual(["tomatoes"]);
    await expect(pc.opening.invite("Cy")).rejects.toMatchObject({ status: 409, message: OPENING_TEXTS.closed });
    await expect(pc.opening.inviteAgain("local")).rejects.toMatchObject({ code: "closed" });
    expect(await pc.opening.set("internet")).toMatchObject({ level: "internet", origin: OUT });
    expect(await alice.notes()).toEqual(["tomatoes"]);
    await expect(browser(g, OUT).follow(link)).rejects.toMatchObject({ status: 401 });
  });

  it("refuses to open with no name, or at an address that is not one", async () => {
    const pc = browser(garden(), HERE);
    await expect(pc.opening.set("private", { origin: OUT })).rejects.toMatchObject({ status: 400, code: "owner" });
    await expect(pc.opening.set("private", { origin: OUT, name: "x".repeat(61) })).rejects.toMatchObject({ code: "name" });
    await expect(pc.opening.set("private", { name: "Alice" })).rejects.toMatchObject({ code: "origin" });
    await expect(pc.opening.set("friends" as "private")).rejects.toMatchObject({ code: "level" });
    expect(await pc.opening.state()).toMatchObject({ level: "me", people: [] });
    for (const bad of ["http://pc.example.org", "https://localhost", "https://a.localhost", "https://192.168.1.4", "https://[::1]", "https://x.org/app", "https://x.org/?a", "https://u:p" + "@x.org", "x.org", 4, null])
      expect(() => publicOrigin(bad), String(bad)).toThrow("https://<name>");
    expect(publicOrigin(" https://X.example.org:8443/ ")).toBe("https://x.example.org:8443");
  });
});

describe("the people let in", () => {
  it("come by an invitation, once, with their own data and no say on the setting", async () => {
    const { alice, g } = await opened();
    const { id, link } = await alice.opening.invite(" Bo ");
    expect(link).toMatch(/^https:\/\/pc\.example\.ts\.net\/#key=/);
    const bo = browser(g, OUT);
    expect(await bo.follow(link)).toEqual({ user: { id, displayName: "Bo" }, passkeys: 0 });
    expect(bo.shown).toEqual(["/"]);
    await bo.signIn.register({});
    expect(await bo.notes()).toEqual([]);
    await expect(browser(g, OUT).follow(link)).rejects.toMatchObject({ status: 401, message: OPENING_TEXTS.key });
    expect(await bo.opening.state()).toEqual({ level: "private", origin: OUT, owner: false });
    for (const act of [() => bo.opening.set("internet"), () => bo.opening.invite("Cy"), () => bo.opening.remove("local")]) await expect(act()).rejects.toMatchObject({ status: 403 });
    await expect(browser(g, OUT).opening.set("me")).rejects.toMatchObject({ status: 401 });
  });

  it("can end their sessions elsewhere, and nobody else's", async () => {
    const { alice, pc, g } = await opened();
    const { link } = await alice.opening.invite("Bo");
    const bo = browser(g, OUT);
    await bo.follow(link);
    expect(await pc.notes()).toEqual(["tomatoes"]);
    expect(await alice.signIn.signOutElsewhere()).toEqual({ ended: 1 });
    expect([await pc.notes(), await alice.notes(), await bo.notes()]).toEqual([401, ["tomatoes"], []]);
    await expect(pc.signIn.signOutElsewhere()).rejects.toMatchObject({ status: 401 });
  });

  it("nobody signs up alone", async () => {
    const { g } = await opened();
    await expect(browser(g, OUT).signIn.register({ displayName: "Eve" })).rejects.toThrow(OPENING_TEXTS.noSignUp);
    await expect(browser(g, OUT).signIn.register({ displayName: "Eve", invite: "" })).rejects.toThrow(OPENING_TEXTS.noSignUp);
  });

  it("an invitation ends after seven days, and a new one ends the former", async () => {
    const { alice, g, clock } = await opened();
    const first = await alice.opening.invite("Bo");
    const second = await alice.opening.inviteAgain(first.id);
    await expect(browser(g, OUT).follow(first.link)).rejects.toMatchObject({ status: 401 });
    clock.at += 7 * 86_400_000 + 1;
    await expect(browser(g, OUT).follow(second.link)).rejects.toMatchObject({ status: 401 });
    await expect(alice.opening.inviteAgain("nobody")).rejects.toMatchObject({ status: 404 });
  });

  it("two uses at once of one key let one person in", async () => {
    const { alice, g, db } = await opened();
    const { link } = await alice.opening.invite("Bo");
    const got = await Promise.allSettled([browser(g, OUT).follow(link), browser(g, OUT).follow(link)]);
    expect(got.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    // Both read the row before either takes it.
    const slow = openingStore({ ...db, first: async <T,>(sql: string, params?: SqlValue[]) => { const r = await db.first<T>(sql, params); await new Promise((ok) => setTimeout(ok, 20)); return r; } });
    const key = await slow.ownerKey();
    expect((await Promise.all([slow.useKey(key), slow.useKey(key)])).filter(Boolean)).toEqual(["local"]);
  });

  it("are taken out at once; the owner never is", async () => {
    const { alice, g } = await opened();
    const { id, link } = await alice.opening.invite("Bo");
    const bo = browser(g, OUT);
    await bo.follow(link);
    expect(await bo.notes()).toEqual([]);
    await alice.opening.remove(id);
    expect(await bo.notes()).toBe(401);
    await expect(alice.opening.remove("local")).rejects.toMatchObject({ status: 400 });
    await expect(g.opening.store.remove("local")).rejects.toMatchObject({ code: "owner" });
    await expect(alice.opening.remove(id)).rejects.toMatchObject({ status: 404 });
  });
});

describe("what comes from elsewhere", () => {
  it("is never taken for this computer, whatever host it names", async () => {
    const g = garden();
    await browser(g, HERE).write("tomatoes");
    const disguised = browser(g, HERE, true);
    expect(await disguised.notes()).toBe(403);
    await expect(disguised.opening.set("internet", { origin: OUT, name: "Eve" })).rejects.toMatchObject({ status: 403 });
    for (const host of ["127.0.0.1:9999", "evil.example", "localhost"]) expect((await g.server.fetch(new Request(HERE, { headers: { host } }))).status, host).toBe(403);
  });

  it("changes nothing from another site's page, or with no origin said", async () => {
    const { alice, g } = await opened();
    const post = (path: string, body: unknown, origin: string) => alice.call(path, { method: "POST", headers: { origin }, body: JSON.stringify(body) });
    expect((await post("/api/opening", { level: "me" }, "https://evil.example")).status).toBe(403);
    expect((await post("/api/opening", { level: "me" }, HERE)).status).toBe(403);
    const { link } = await alice.opening.invite("Bo");
    expect((await post("/auth/key", { key: new URL(link).hash.slice(5) }, "https://evil.example")).status).toBe(403);
    // The routes hold the rule themselves, whatever server carries them.
    const bare = (path: string) => g.opening.routes.request(`${HERE}${path}`, { method: "POST", headers: { host: `127.0.0.1:${PORT}` }, body: "{}" });
    expect((await bare("/auth/key")).status).toBe(403);
    await g.opening.store.close();
    expect((await bare("/api/opening")).status).toBe(403);
    expect((await g.opening.routes.request("http://evil.example/auth/me")).status).toBe(403);
    expect((await g.opening.routes.request("http://evil.example/auth/key", { method: "POST" })).status).toBe(403);
    expect((await g.opening.routes.request("http://evil.example/api/opening")).status).toBe(200);
  });

  it("a new address takes over from the former, and the owner has a key for it", async () => {
    const { alice, g } = await opened();
    const NEW = "https://garden.example.org";
    const { link } = await alice.opening.set("internet", { origin: NEW });
    expect((await alice.call("/")).status).toBe(403);
    const there = browser(g, NEW);
    expect(await there.follow(link!)).toMatchObject({ user: { id: "local" } });
    await there.signIn.register({});
    expect(await there.notes()).toEqual(["tomatoes"]);
    expect(await there.opening.set("private")).toEqual({ level: "private", origin: NEW });
  });
});

it("carries more ways in at each address, and lets a fault of the store through", async () => {
  const asked: string[] = [];
  const more: OpeningOptions["more"] = (signIn) => (asked.push(signIn.origin), new Hono().get("/auth/common", (c) => c.json({ at: signIn.origin })));
  const { alice, db } = await opened({ more });
  expect(await (await alice.call("/auth/common")).json()).toEqual({ at: OUT });
  expect(asked).toContain(HERE);
  await db.run("DROP TABLE door_keys");
  expect((await alice.call("/api/opening/people", { method: "POST", body: '{"name":"Bo"}' })).status).toBe(500);
});

it("shows its owner who came in and what was refused, when it keeps the trace", async () => {
  const { alice, g } = await opened({ trace: true });
  const { link } = await alice.opening.invite("Bo");
  const bo = browser(g, OUT);
  await bo.follow(link);
  await expect(browser(g, OUT).follow(link)).rejects.toMatchObject({ status: 401 });
  const read = (who: typeof bo) => who.call("/api/opening/events");
  const { events } = (await (await read(alice)).json()) as { events: { kind: string; userId: string | null }[] };
  expect(events[0]).toMatchObject({ kind: "refused-invite", userId: null });
  expect(events[1]).toMatchObject({ kind: "sign-in" });
  expect((await read(bo)).status).toBe(403);
});

it("notes once that somebody was stopped after too many tries, as its guide says", async () => {
  const g = garden({ trace: true }, true);
  await g.opening.store.open("private", OUT, "Alice");
  const stranger = browser(g, OUT);
  const tries = [];
  for (let i = 0; i < 23; i++) tries.push((await stranger.call("/auth/key", { method: "POST", body: '{"key":"guess"}' })).status);
  expect([tries.slice(0, 20).every((s) => s === 401), tries.slice(20)]).toEqual([true, [429, 429, 429]]);
  const kinds = (await g.opening.accounts.events()).map((e) => e.kind);
  expect(kinds.filter((k) => k === "refused-too-many")).toHaveLength(1);
  expect(kinds[0]).toBe("refused-too-many");
});

it("asks its owner their passkey again before changing who gets in, and never on this computer", async () => {
  const care = {};
  const { alice, g } = await opened({ care });
  await expect(alice.signIn.sure(() => alice.opening.invite("Bo"))).resolves.toMatchObject({ id: expect.any(String) });
  g.clock.at += 10 * 60_000;
  await expect(alice.opening.invite("Cy")).rejects.toMatchObject({ status: 403, code: "recheck" });
  await expect(alice.signIn.sure(() => alice.opening.invite("Cy"))).resolves.toMatchObject({ id: expect.any(String) });
  // The computer's holder came in by its key: their passkey belongs to the other address.
  const here = browser(g, HERE);
  await here.follow(`${HERE}/#key=${await g.opening.store.ownerKey()}`);
  g.clock.at += 10 * 60_000;
  await here.opening.set("me");
});

it("answers at a name of its own on this computer, and there alone", async () => {
  const { g } = await opened();
  const at = (host: string, more = {}) => g.opening.admit(new Request(`http://${host}/api/health`, { headers: { host, ...more } }));
  const port = new URL(HERE).port;
  expect(await at(`garden.localhost:${port}`)).toBe(true);
  expect(await at(`garden.localhost:${port}`, { "x-forwarded-for": "10.0.0.2" })).toBe(false);
  for (const host of [`garden.localhost:1${port}`, `localhost.example.org:${port}`]) expect(await at(host)).toBe(false);
});

describe("an app that is never opened to the internet", () => {
  it("refuses the level, and reads a store that has it as closed", async () => {
    const g = garden({ atMost: "private" });
    const here = browser(g, HERE);
    const set = (level: string) => here.call("/api/opening", { method: "POST", body: JSON.stringify({ level, origin: OUT, name: "Alice" }) });
    const no = await set("internet");
    expect([no.status, await no.json()]).toMatchObject([403, { code: "too-far" }]);
    expect((await set("private")).status).toBe(200);
    expect(await (await here.call("/api/opening")).json()).toMatchObject({ level: "private", atMost: "private" });
    await g.db.run("UPDATE opening SET level = 'internet'");
    expect(await g.opening.store.read()).toMatchObject({ level: "me" });
  });

  it("answers the private network's devices, and nobody else by the same address", async () => {
    const g = garden({ atMost: "private" });
    await g.opening.store.open("private", OUT, "Alice");
    const from = async (forwarded?: string) => (await g.server.fetch(new Request(`${HERE}/auth/mode`, { headers: { host: new URL(OUT).host, ...(forwarded === undefined ? {} : { "x-forwarded-for": forwarded }) } }))).status;
    for (const a of ["100.64.0.7", "192.168.1.20", "10.0.0.3", "172.20.1.1", "fd7a:115c:a1e0::5", "::ffff:100.100.1.1", "203.0.113.7, 100.64.0.7"]) expect([a, await from(a)]).toEqual([a, 200]);
    for (const a of ["203.0.113.7", "100.64.0.7, 203.0.113.7", "100.128.0.1", "172.32.0.1", "2001:db8::1", "fd.example.org", "127.0.0.1", undefined]) expect([a, await from(a)]).toEqual([a, 403]);
  });
});

describe("two apps at one name, each on its port", () => {
  // A device keeps one passkey for a name and a handle: the same handle in both would erase the first app's.
  it("the owner's passkeys have a handle and a title of their own in each", async () => {
    const asked = await Promise.all(
      ["garden", "pantry"].map(async (cookie) => {
        const g = garden({ cookie, name: cookie });
        await g.opening.store.open("private", OUT, "Alice");
        const inside = new Headers({ host: new URL(OUT).host, origin: OUT, "x-forwarded-for": "203.0.113.7" });
        const post = (path: string, body: unknown) => g.server.fetch(new Request(`${HERE}${path}`, { method: "POST", headers: inside, body: JSON.stringify(body) }));
        const entered = await post("/auth/key", { key: await g.opening.store.ownerKey() });
        inside.set("cookie", entered.headers.getSetCookie()[0]!.split(";")[0]!);
        return (await (await post("/auth/register/options", {})).json()) as { rp: { id: string }; user: { id: string; name: string; displayName: string } };
      }),
    );
    expect(asked[0]!.rp.id).toBe(asked[1]!.rp.id);
    expect(asked[0]!.user.id).not.toBe(asked[1]!.user.id);
    expect(asked.map((a) => a.user.name)).toEqual(["Alice (garden)", "Alice (pantry)"]);
    expect(asked[0]!.user.displayName).toBe("Alice");
  });
});
