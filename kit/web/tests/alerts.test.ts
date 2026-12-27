// The other ways to tell someone (ADR-2026-12-25-kit-alerts-and-ai-choice): ntfy, Telegram, a mail. Nothing
// leaves this machine here: the services are played in memory.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ALERTS_MIGRATION, createAlerts, randomCode, type Alerts, type AlertsOptions, type AlertWords, type Ways, type WayView } from "../src/alerts/index.ts";
import type { Push } from "../src/push/index.ts";
import type { SqlDb } from "../src/store/db.ts";
import { sqliteDb } from "../src/store/sqlite-node.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
let db: SqlDb, alerts: Alerts, at: Date, answer: number, down: boolean;
let calls: { url: string; body: Json }[], mails: (AlertWords & { to: string })[], updates: Json[], failures: string[];

const net = async (url: string, init: RequestInit) => {
  if (down) throw new Error(`cannot reach ${url}`);
  const body = JSON.parse(String(init.body)), method = /\/bot[^/]+\/(\w+)$/.exec(url)?.[1];
  calls.push({ url, body });
  if (method === "getMe") return Response.json({ ok: true, result: { username: "garden_bot" } });
  if (method === "getUpdates") {
    updates = updates.filter((u) => u.update_id >= (body.offset ?? 0));
    return Response.json({ ok: true, result: updates });
  }
  return Response.json({ ok: answer < 300 }, { status: answer });
};
const all = (): Ways => ({ ntfy: { base: "https://ntfy.test" }, telegram: { token: "1:SECRET" }, mail: { send: async (to, w) => { if (answer >= 300) throw new Error("no"); mails.push({ to, ...w }); } } });
const open = (ways: Ways, more: Partial<AlertsOptions> = {}) => {
  alerts = createAlerts({ db, app: { id: "garden", name: "Garden" }, ways, fetch: net, now: () => at, userOf: (r) => r.headers.get("x-user"), onFailure: (k) => failures.push(k), ...more });
};
const post = async (user: string | null, verb: string, body: unknown, headers: Record<string, string> = {}): Promise<Json> => {
  const res = await alerts.routes.request(`/api/alerts/${verb}`, { method: "POST", headers: { "content-type": "application/json", ...(user ? { "x-user": user } : {}), ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: res.status, ...((await res.json()) as object) };
};
const one = async (user: string, kind: string) => (await alerts.view(user)).find((w) => w.kind === kind) as WayView;
const later = (min: number) => { at = new Date(at.getTime() + min * 60_000); };
const sentTo = (host: string) => calls.filter((c) => c.url.startsWith(host) && !/get(Me|Updates)$/.test(c.url)).map((c) => c.body);
const press = (code: string, id: number, n: number, type = "private") => ({ update_id: n, message: { text: `/start ${code}`, chat: { id, type } } });
const codeOf = async (user: string) => new URL((await one(user, "telegram")).link).searchParams.get("start") ?? "";

beforeEach(() => {
  const raw = new DatabaseSync(":memory:");
  raw.exec(ALERTS_MIGRATION);
  db = sqliteDb(raw);
  calls = []; mails = []; updates = []; failures = []; answer = 200; down = false;
  at = new Date("2027-01-12T10:00:00Z");
  open(all());
});

describe("ntfy", () => {
  it("sends nothing before the topic was tried, then the words without their address", async () => {
    expect(await post("alice", "start", { kind: "ntfy" })).toMatchObject({ status: 200 });
    const w = await one("alice", "ntfy");
    expect(w).toMatchObject({ on: false, waiting: true, link: `https://ntfy.test/${w.address}` });
    expect(w.address).toMatch(/^garden-\w{24}$/);
    expect(await alerts.tell("alice", { title: "Water", body: "The tomatoes" })).toEqual({ sent: [], failed: [], push: null, reached: false });
    expect(calls).toEqual([]);
    expect(await post("alice", "confirm", { kind: "ntfy" })).toMatchObject({ status: 200 });
    expect(await alerts.tell("alice", { title: "Water", body: "The tomatoes", url: "/#m=PRIVATE" })).toMatchObject({ sent: ["ntfy"], reached: true });
    expect(sentTo("https://ntfy.test")).toEqual([{ topic: w.address, title: "Essai réussi", message: "C'est ici que Garden vous préviendra." }, { topic: w.address, title: "Water", message: "The tomatoes" }]);
    expect(JSON.stringify(calls)).not.toContain("PRIVATE");
  });

  it("is started once, says a failure without the topic, and leaves nothing when stopped", async () => {
    await post("alice", "start", { kind: "ntfy" });
    answer = 500;
    expect(await post("alice", "confirm", { kind: "ntfy" })).toMatchObject({ status: 400, code: "no-answer" });
    answer = 200;
    await post("alice", "confirm", { kind: "ntfy" });
    const { address } = await one("alice", "ntfy");
    await post("alice", "start", { kind: "ntfy" });
    await post("alice", "confirm", { kind: "ntfy" });
    expect((await one("alice", "ntfy")).address).toBe(address);
    down = true;
    expect(await alerts.tell("alice", { title: "x" })).toMatchObject({ sent: [], failed: ["ntfy"], reached: false });
    expect(failures).toEqual(["ntfy"]);
    expect(await post("alice", "test", { kind: "ntfy" })).toMatchObject({ code: "no-answer" });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { onFailure, ...rest } = { db, app: { id: "garden", name: "Garden" }, ways: all(), fetch: net, now: () => at, onFailure: undefined };
    await createAlerts(rest).tell("alice", { title: "x" });
    expect(log.mock.calls).toEqual([["garden: a message did not leave by ntfy"]]);
    log.mockRestore();
    await post("alice", "stop", { kind: "ntfy" });
    expect(await one("alice", "ntfy")).toEqual({ kind: "ntfy", on: false, waiting: false, link: "", address: "" });
    expect(JSON.stringify(await db.all("SELECT * FROM alert_ways"))).not.toContain(address);
  });
});

describe("Telegram", () => {
  it("knows each person by their own code, whoever comes back first", async () => {
    await post("alice", "start", { kind: "telegram" });
    await post("bob", "start", { kind: "telegram" });
    expect((await one("alice", "telegram")).link).toMatch(/^https:\/\/t\.me\/garden_bot\?start=\w{24}$/);
    expect(await post("alice", "confirm", { kind: "telegram" })).toMatchObject({ status: 400, code: "not-seen" });
    updates = [press("someone-elses-code", 9, 1), press(await codeOf("bob"), 22, 2), press(await codeOf("alice"), 11, 3)];
    expect(await post("alice", "confirm", { kind: "telegram" })).toMatchObject({ status: 200 });
    // Bob's « Start » was read in the same go, and is not lost.
    expect([updates, (await one("bob", "telegram")).on]).toEqual([[], true]);
    await alerts.tell("bob", { title: "Water" });
    expect(sentTo("https://api.telegram.org")).toEqual([{ chat_id: "11", text: "Essai réussi\nC'est ici que Garden vous préviendra." }, { chat_id: "22", text: "Water" }]);
  });

  it("takes no group and no old code, and forgets who blocked the robot", async () => {
    await post("alice", "start", { kind: "telegram" });
    const mine = await codeOf("alice");
    updates = [press(mine, -5, 1, "group")];
    expect(await post("alice", "confirm", { kind: "telegram" })).toMatchObject({ code: "not-seen" });
    later(16);
    expect(await post("alice", "confirm", { kind: "telegram" })).toMatchObject({ code: "old" });
    await post("alice", "start", { kind: "telegram" });
    updates = [press(mine, 7, 2), press(await codeOf("alice"), 11, 3)];
    await post("alice", "confirm", { kind: "telegram" });
    answer = 403;
    expect(await alerts.tell("alice", { title: "x" })).toMatchObject({ failed: ["telegram"] });
    expect([(await one("alice", "telegram")).on, failures]).toEqual([false, []]);
  });

  it("asks a new robot's name when the owner changes it, and says when Telegram is silent", async () => {
    const ways = all();
    open(ways);
    await post("alice", "start", { kind: "telegram" });
    await alerts.view("alice");
    expect(calls.filter((c) => c.url.endsWith("getMe"))).toHaveLength(1);
    ways.telegram = { token: "2:OTHER" };
    down = true;
    expect((await one("alice", "telegram")).link).toBe("");
    expect(await post("bob", "start", { kind: "telegram" })).toMatchObject({ code: "no-answer" });
    expect(await post("alice", "confirm", { kind: "telegram" })).toMatchObject({ code: "not-seen" });
  });
});

describe("a mail", () => {
  const code = (i: number) => /\d{6}/.exec(mails[i]?.title ?? "")?.[0] ?? "";
  it("needs the code that was sent there, five tries at most", async () => {
    expect(await post("alice", "start", { kind: "mail", address: "alice@example.org\r\nBcc: x@example.org" })).toMatchObject({ code: "address" });
    expect(await post("alice", "start", { kind: "mail" })).toMatchObject({ code: "address" });
    await post("alice", "start", { kind: "mail", address: " alice@example.org " });
    expect(await one("alice", "mail")).toMatchObject({ waiting: true, address: "a…@example.org", link: "" });
    const wrong = code(0) === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) expect(await post("alice", "confirm", { kind: "mail", code: wrong })).toMatchObject({ code: "code" });
    expect(await post("alice", "confirm", { kind: "mail", code: code(0) })).toMatchObject({ code: "tries" });
    expect(await post("alice", "start", { kind: "mail", address: "alice@example.org" })).toMatchObject({ code: "wait" });
    later(3);
    await post("alice", "start", { kind: "mail", address: "alice@example.org" });
    expect(await post("alice", "confirm", { kind: "mail", code: `${code(1).slice(0, 3)} ${code(1).slice(3)}` })).toMatchObject({ status: 200 });
    await alerts.tell("alice", { title: "Water", body: "The tomatoes" });
    expect(mails[2]).toEqual({ to: "alice@example.org", title: "Water", body: "The tomatoes" });
  });

  it("waits for no code when the mail did not leave, and cannot flood an address", async () => {
    answer = 500;
    expect(await post("alice", "start", { kind: "mail", address: "other@example.org" })).toMatchObject({ code: "no-answer" });
    expect(await one("alice", "mail")).toMatchObject({ waiting: false, address: "" });
    answer = 200;
    for (let i = 0; i < 8; i++) {
      await post("alice", "start", { kind: "mail", address: "other@example.org" });
      await post("alice", "stop", { kind: "mail" });
      later(3);
    }
    expect(mails).toHaveLength(4);
    expect(await post("alice", "start", { kind: "mail", address: "other@example.org" })).toMatchObject({ code: "too-many" });
    later(24 * 60);
    expect(await post("alice", "start", { kind: "mail", address: "other@example.org" })).toMatchObject({ status: 200 });
  });
});

describe("a Discord channel and a webhook", () => {
  const HOOK = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz-KEY_KEY";
  const OTHER = "https://hooks.test/services/T000/B000/KEYKEYKEY";
  const hooks = (): Ways => ({ discord: {}, webhook: { hosts: ["hooks.test"] } });
  const codeIn = (url: string, field: string) => /\b(\d{6})\b/.exec(String(calls.findLast((c) => c.url === url)?.body[field]))?.[1] ?? "";

  it("takes a Discord webhook, proves it by a code read in the channel, and never shows its key again", async () => {
    open(hooks());
    for (const address of ["", "https://discord.com/api/webhooks/12/short", "https://evil.test/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz", HOOK.replace("https", "http"), `${HOOK}?wait=1`])
      expect(await post("alice", "start", { kind: "discord", address })).toMatchObject({ status: 400, code: "address" });
    expect(calls).toEqual([]);
    const started = await post("alice", "start", { kind: "discord", address: HOOK });
    expect(started).toMatchObject({ status: 200 });
    expect(JSON.stringify(started)).not.toContain("KEY_KEY");
    expect(await one("alice", "discord")).toMatchObject({ on: false, waiting: true, link: "", address: "Discord …5678" });
    expect(calls.at(-1)).toMatchObject({ url: HOOK, body: { allowed_mentions: { parse: [] } } });
    expect(await alerts.tell("alice", { title: "Water" })).toMatchObject({ sent: [] });
    expect(await post("alice", "confirm", { kind: "discord", code: "000000" })).toMatchObject({ status: 400, code: "code" });
    expect(await post("alice", "confirm", { kind: "discord", code: codeIn(HOOK, "content") })).toMatchObject({ status: 200 });
    expect(await alerts.tell("alice", { title: "Water", body: "The tomatoes", url: "/#m=PRIVATE" })).toMatchObject({ sent: ["discord"], reached: true });
    expect(calls.at(-1)?.body).toEqual({ content: "Water\nThe tomatoes", allowed_mentions: { parse: [] } });
    expect(JSON.stringify(calls.map((c) => c.body))).not.toContain("PRIVATE");
    expect(JSON.stringify(await alerts.view("alice"))).not.toContain("KEY_KEY");
  });

  it("calls a webhook only on a host the owner allowed, over https, with no account in it", async () => {
    open(hooks());
    const withAccount = `https://${["someone", "word"].join(":")}@hooks.test/hook`; // an invented account, to be refused
    for (const address of ["https://elsewhere.test/hook", "http://hooks.test/hook", withAccount, "https://hooks.test:8443/hook", "https://127.0.0.1/hook", "not an address"])
      expect(await post("alice", "start", { kind: "webhook", address })).toMatchObject({ status: 400, code: "address" });
    expect(calls).toEqual([]);
    expect(await post("alice", "start", { kind: "webhook", address: OTHER })).toMatchObject({ status: 200 });
    expect(await one("alice", "webhook")).toMatchObject({ waiting: true, address: "hooks.test" });
    expect(await post("alice", "confirm", { kind: "webhook", code: codeIn(OTHER, "text") })).toMatchObject({ status: 200 });
    await alerts.tell("alice", { title: "Water", body: "The tomatoes" });
    expect(calls.at(-1)).toEqual({ url: OTHER, body: { title: "Water", body: "The tomatoes", text: "Water\nThe tomatoes" } });
    // The owner takes the host away: nothing is called there any more.
    open({ discord: {}, webhook: { hosts: ["other.test"] } });
    const before = calls.length;
    expect(await alerts.tell("alice", { title: "x" })).toMatchObject({ sent: [], failed: ["webhook"] });
    expect(calls.length).toBe(before);
  });

  it("waits for no code when it did not leave, cannot flood a channel, and forgets a webhook that was deleted", async () => {
    open(hooks());
    answer = 500;
    expect(await post("alice", "start", { kind: "discord", address: HOOK })).toMatchObject({ status: 400, code: "no-answer" });
    expect(await one("alice", "discord")).toMatchObject({ on: false, waiting: false });
    answer = 200;
    expect(await post("alice", "start", { kind: "discord", address: HOOK })).toMatchObject({ status: 200 });
    expect(await post("alice", "start", { kind: "discord", address: HOOK })).toMatchObject({ code: "wait" });
    await post("alice", "confirm", { kind: "discord", code: codeIn(HOOK, "content") });
    answer = 404;
    expect(await alerts.tell("alice", { title: "x" })).toMatchObject({ sent: [], failed: ["discord"] });
    expect(failures).toEqual([]);
    expect(await one("alice", "discord")).toMatchObject({ on: false });
    answer = 200;
    expect(await alerts.tell("alice", { title: "x" })).toMatchObject({ sent: [], failed: [] });
  });

  it("is offered only when this server says so", async () => {
    expect(await post("alice", "start", { kind: "discord", address: HOOK })).toMatchObject({ code: "way" });
    expect(await post("alice", "start", { kind: "webhook", address: OTHER })).toMatchObject({ code: "way" });
  });
});

describe("every way", () => {
  it("is offered only when this server has it", async () => {
    expect((await alerts.view("alice")).map((w) => w.kind)).toEqual(["ntfy", "telegram", "mail"]);
    await post("alice", "start", { kind: "ntfy" });
    await post("alice", "confirm", { kind: "ntfy" });
    open({});
    expect(await alerts.view("alice")).toEqual([]);
    expect(await post("alice", "start", { kind: "ntfy" })).toMatchObject({ code: "way" });
    expect(await alerts.tell("alice", { title: "x" })).toMatchObject({ sent: [], failed: [] });
  });

  it("is a signed-in person's, asked by this app's page", async () => {
    expect((await alerts.routes.request("/api/alerts")).status).toBe(401);
    expect(await (await alerts.routes.request("/api/alerts", { headers: { "x-user": "alice" } })).json()).toMatchObject({ ok: true, ways: [{ kind: "ntfy" }, { kind: "telegram" }, { kind: "mail" }] });
    expect(await post(null, "start", { kind: "ntfy" })).toMatchObject({ status: 401 });
    expect(await post("alice", "start", { kind: "ntfy" }, { "sec-fetch-site": "cross-site" })).toMatchObject({ status: 403 });
    expect(await post("alice", "start", { kind: "ntfy" }, { "content-type": "text/plain" })).toMatchObject({ status: 403 });
    for (const bad of ["not json", "3", "null", JSON.stringify({ kind: "ntfy", x: "y".repeat(9000) }), { kind: "pigeon" }]) expect(await post("alice", "start", bad)).toMatchObject({ status: 400, code: "way" });
  });

  it("goes with the browser's notifications, which may be off without stopping the others", async () => {
    const told: unknown[] = [];
    const push = { notify: async (...a: unknown[]) => { told.push(a); return { sent: 1, gone: 0, failed: [] }; } } as unknown as Push;
    open(all(), { push });
    expect(await alerts.tell("alice", { title: "x", url: "/today" })).toEqual({ sent: [], failed: [], push: { sent: 1, gone: 0, failed: [] }, reached: true });
    expect(told).toEqual([["alice", { title: "x", url: "/today" }]]);
    open(all(), { push: { notify: async () => { throw new Error("push is off"); } } as unknown as Push });
    await post("alice", "start", { kind: "ntfy" });
    await post("alice", "confirm", { kind: "ntfy" });
    expect(await alerts.tell("alice", { title: "x" })).toMatchObject({ sent: ["ntfy"], push: null, reached: true });
  });

  it("leaves with the person", async () => {
    await post("alice", "start", { kind: "ntfy" });
    await alerts.forget("alice");
    expect(await db.all("SELECT * FROM alert_ways")).toEqual([]);
  });

  it("says what the app gives it, refuses an odd id, and lets an unforeseen error through", async () => {
    open(all(), { texts: () => ({ test: { title: "It works", body: "" }, code: (c) => ({ title: c, body: "" }) }) });
    await post("alice", "start", { kind: "ntfy" });
    await post("alice", "confirm", { kind: "ntfy" });
    expect(sentTo("https://ntfy")[0]).toMatchObject({ title: "It works" });
    expect(() => open(all(), { app: { id: "Not An Id", name: "x" } })).toThrow("not an app id");
    await db.run("DROP TABLE alert_ways");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await alerts.routes.request("/api/alerts/stop", { method: "POST", headers: { "content-type": "application/json", "x-user": "alice" }, body: '{"kind":"ntfy"}' })).status).toBe(500);
    quiet.mockRestore();
  });

  it("draws its codes from the letters it is given", () => {
    expect(randomCode(400, "01")).toMatch(/^(?=.*0)(?=.*1)[01]{400}$/);
    expect(new Set(Array.from({ length: 50 }, () => randomCode(24))).size).toBe(50);
  });
});
