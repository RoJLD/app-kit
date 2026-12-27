import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createPush, fromB64url, isPushEndpoint, MAX_DEVICES, PUSH_MIGRATION, pushStore, pushWriteAllowed, targetOf, validKeys, type PushSend, type PushTarget } from "../src/push/index.ts";
import { sqliteDb } from "../src/store/sqlite-node.ts";
import { RFC, subscription } from "../src/testing/push.ts";

const FCM = "https://fcm.googleapis.com/fcm/send/abc";
const MOZ = "https://updates.push.services.mozilla.com/wpush/v2/x";
const KEY = "BPub"; // the page only reads it back

function db() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(PUSH_MIGRATION);
  return sqliteDb(raw);
}

const at = (s: number) => () => new Date(Date.UTC(2026, 11, 8, 10, 0, s));
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://127.0.0.1:8820${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

function recorder(statuses: Record<string, number | "throw"> = {}) {
  const sent: { to: PushTarget; payload: string }[] = [];
  const send: PushSend = async (to, payload) => {
    const s = statuses[to.endpoint];
    if (s === "throw") throw new Error("network down");
    sent.push({ to, payload });
    return s ?? 201;
  };
  return { sent, send };
}

describe("subscriptions' checks", () => {
  it("point at a known push service over https only", () => {
    for (const ok of [FCM, "https://web.push.apple.com/QH4x", MOZ, "https://wns2-par02p.notify.windows.com/w/?token=x"]) expect(isPushEndpoint(ok), ok).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://127.0.0.1/x", "https://evil.example/fcm.googleapis.com", "https://fcm.googleapis.com.evil.example/x", "https://u:p" + "@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "not a url"]) { // gitleaks:allow
      expect(isPushEndpoint(bad), bad).toBe(false);
    }
  });

  it("carry a 65-byte P-256 point and a 16-byte secret", () => {
    expect(validKeys(RFC.uaPublic, RFC.auth)).toBe(true);
    expect(validKeys(RFC.uaPublic.slice(0, -4), RFC.auth)).toBe(false);
    expect(validKeys(RFC.uaPublic, RFC.salt + "AA")).toBe(false);
    expect(validKeys("not base64url!", RFC.auth)).toBe(false);
    expect(validKeys(RFC.uaPublic + "A".repeat(80), RFC.auth)).toBe(false);
    expect([...fromB64url("AQID")]).toEqual([1, 2, 3]);
  });

  it("read the page's body, its label cleaned and cut", () => {
    expect(targetOf(subscription(FCM, "  Pixel\u0007 7  "))).toEqual({ target: { endpoint: FCM, p256dh: RFC.uaPublic, auth: RFC.auth }, label: "Pixel 7" });
    expect(targetOf({ ...subscription(FCM), label: "x".repeat(99) })).toMatchObject({ label: "x".repeat(60) });
    expect(targetOf({ ...subscription(FCM), label: 3 })).toMatchObject({ label: null });
    expect(targetOf(null)).toMatch(/JSON object/);
    expect(targetOf({ endpoint: "https://evil.example/x", keys: subscription(FCM).keys })).toMatch(/endpoint/);
    expect(targetOf({ endpoint: FCM + "x".repeat(2048), keys: subscription(FCM).keys })).toMatch(/endpoint/);
    expect(targetOf({ endpoint: FCM })).toMatch(/keys/);
    expect(targetOf({ endpoint: "http://127.0.0.1:9/push", keys: subscription(FCM).keys }, () => true)).toMatchObject({ label: null });
  });

  it("are written by this app's page only: a JSON body, never another site", () => {
    expect(pushWriteAllowed(post("/api/push/subscribe", {}))).toBe(true);
    expect(pushWriteAllowed(post("/api/push/subscribe", {}, { "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(pushWriteAllowed(post("/api/push/subscribe", {}, { "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(pushWriteAllowed(post("/api/push/subscribe", {}, { "content-type": "text/plain" }))).toBe(false);
  });
});

describe("the store", () => {
  it("keeps one row per endpoint, moved to the last user with its new keys", async () => {
    const s = pushStore(db());
    await s.save("ann", { endpoint: FCM, p256dh: "a", auth: "b" }, "phone", "2026-12-08T10:00:00Z");
    await s.save("bob", { endpoint: FCM, p256dh: RFC.uaPublic, auth: RFC.auth }, null, "2026-12-08T10:00:01Z");
    expect(await s.list("ann")).toEqual([]);
    expect(await s.list("bob")).toEqual([{ endpoint: FCM, user: "bob", p256dh: RFC.uaPublic, auth: RFC.auth, label: null, created_at: "2026-12-08T10:00:00Z", last_sent_at: null }]);
    await s.sent(FCM, "2026-12-08T11:00:00Z");
    expect((await s.list(null))[0]?.last_sent_at).toBe("2026-12-08T11:00:00Z");
    expect(await s.remove("ann", FCM)).toBe(0);
    expect(await s.remove("bob", FCM)).toBe(1);
    await s.save("bob", { endpoint: MOZ, p256dh: "a", auth: "b" }, null, "x");
    await s.drop(MOZ);
    expect(await s.list(null)).toEqual([]);
  });

  it("keeps a user's newest devices past the cap", async () => {
    const s = pushStore(db(), 2);
    for (const n of [1, 2, 3]) await s.save("ann", { endpoint: `${FCM}${n}`, p256dh: "a", auth: "b" }, null, `2026-12-08T10:00:0${n}Z`);
    await s.save("bob", { endpoint: MOZ, p256dh: "a", auth: "b" }, null, "2026-12-08T09:00:00Z");
    expect((await s.list("ann")).map((r) => r.endpoint)).toEqual([`${FCM}2`, `${FCM}3`]);
    expect(await s.list("bob")).toHaveLength(1);
    expect(MAX_DEVICES).toBe(20);
  });
});

describe("the routes", () => {
  it("say the server's key, whether it sends and this user's devices", async () => {
    const off = createPush({ db: db(), publicKey: null, send: null });
    const r = await off.routes.fetch(new Request("http://127.0.0.1:8820/api/push"));
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ publicKey: null, sending: false, why: "no VAPID keys on this server", devices: 0 });
    const half = createPush({ db: db(), publicKey: KEY, send: null, offReason: "push.json has no subject" });
    expect(await (await half.routes.fetch(new Request("http://127.0.0.1:8820/api/push"))).json()).toMatchObject({ publicKey: KEY, sending: false, why: "push.json has no subject" });
    expect(createPush({ db: db(), publicKey: KEY, send: null }).routes).toBeTruthy();
  });

  it("subscribe a device, then unsubscribe it", async () => {
    const { send } = recorder();
    const push = createPush({ db: db(), publicKey: KEY, send, now: at(0) });
    const r = await push.routes.fetch(post("/api/push/subscribe", subscription(FCM)));
    expect(r.status).toBe(201);
    expect(await push.store.list("local")).toMatchObject([{ endpoint: FCM, label: "Android", created_at: "2026-12-08T10:00:00.000Z" }]);
    expect(await (await push.routes.fetch(new Request("http://127.0.0.1:8820/api/push"))).json()).toEqual({ publicKey: KEY, sending: true, devices: 1 });
    const u = await push.routes.fetch(post("/api/push/unsubscribe", { endpoint: FCM }));
    expect(await u.json()).toEqual({ ok: true, removed: 1 });
    expect(await push.store.list(null)).toEqual([]);
  });

  it("refuse what is not a subscription, another site, no user, or no key", async () => {
    const push = createPush({ db: db(), publicKey: KEY, send: null, userOf: (req) => req.headers.get("x-user") });
    const asAnn = { "x-user": "ann" };
    expect((await push.routes.fetch(post("/api/push/subscribe", subscription("https://evil.example/x"), asAnn))).status).toBe(400);
    expect((await push.routes.fetch(post("/api/push/subscribe", "not json", asAnn))).status).toBe(400);
    expect((await push.routes.fetch(post("/api/push/subscribe", "x".repeat(9000), asAnn))).status).toBe(400);
    expect((await push.routes.fetch(post("/api/push/unsubscribe", {}, asAnn))).status).toBe(400);
    expect((await push.routes.fetch(post("/api/push/subscribe", subscription(FCM), { ...asAnn, "sec-fetch-site": "cross-site" }))).status).toBe(403);
    expect((await push.routes.fetch(post("/api/push/subscribe", subscription(FCM)))).status).toBe(401);
    expect((await push.routes.fetch(post("/api/push/test", {}, asAnn))).status).toBe(503);
    expect((await push.routes.fetch(post("/api/push/other", {}, asAnn))).status).toBe(404);
    const keyless = createPush({ db: db(), publicKey: null, send: null });
    const r = await keyless.routes.fetch(post("/api/push/subscribe", subscription(FCM)));
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ ok: false, why: "no VAPID keys on this server" });
  });

  it("send the test message to this user's devices only", async () => {
    const { sent, send } = recorder();
    const push = createPush({ db: db(), publicKey: KEY, send, userOf: (req) => req.headers.get("x-user"), testMessage: { title: "Garden" } });
    await push.routes.fetch(post("/api/push/subscribe", subscription(FCM), { "x-user": "ann" }));
    await push.routes.fetch(post("/api/push/subscribe", subscription(MOZ), { "x-user": "bob" }));
    const r = await push.routes.fetch(post("/api/push/test", {}, { "x-user": "ann" }));
    expect(await r.json()).toEqual({ ok: true, sent: 1, gone: 0, failed: [] });
    expect(sent).toEqual([{ to: expect.objectContaining({ endpoint: FCM }), payload: '{"title":"Garden"}' }]);
  });
});

describe("notify", () => {
  it("sends to every device of a user, drops the gone ones, reports the failures", async () => {
    const { sent, send } = recorder({ [`${FCM}2`]: 410, [`${FCM}3`]: 404, [`${FCM}4`]: 500, [`${FCM}5`]: "throw" });
    const push = createPush({ db: db(), publicKey: KEY, send, now: at(9) });
    for (const n of [1, 2, 3, 4, 5]) await push.store.save("local", { endpoint: `${FCM}${n}`, p256dh: RFC.uaPublic, auth: RFC.auth }, null, `2026-12-08T09:00:0${n}Z`);
    await push.store.save("other", { endpoint: MOZ, p256dh: RFC.uaPublic, auth: RFC.auth }, null, "2026-12-08T09:00:00Z");
    const report = await push.notify("local", { title: "Garden", body: "Water", url: "/today", tag: "water" });
    expect(report).toEqual({ sent: 1, gone: 2, failed: [{ endpoint: `${FCM}4`, why: "the push service answered 500" }, { endpoint: `${FCM}5`, why: "network down" }] });
    expect(JSON.parse(sent[0]!.payload)).toEqual({ title: "Garden", body: "Water", url: "/today", tag: "water" });
    expect((await push.store.list(null)).map((r) => [r.endpoint, r.last_sent_at])).toEqual([
      [MOZ, null],
      [`${FCM}1`, "2026-12-08T10:00:09.000Z"],
      [`${FCM}4`, null],
      [`${FCM}5`, null],
    ]);
    expect(await push.notify(null, { title: "All" })).toMatchObject({ sent: 2, gone: 0 });
  });

  it("refuses to run without a sender, saying why", async () => {
    await expect(createPush({ db: db(), publicKey: KEY, send: null, offReason: "push.json has no subject" }).notify("local", { title: "x" })).rejects.toThrow("push is off: push.json has no subject");
    await expect(createPush({ db: db(), publicKey: KEY, send: null }).notify("local", { title: "x" })).rejects.toThrow("no sender on this server");
  });
});
