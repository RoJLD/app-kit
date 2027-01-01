import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { clientAddress, clientBlock, isLoopback, peerAddress, rateLimit, type RateLimitOptions } from "../src/server/limit.ts";
import { LIMITS_MIGRATION } from "../src/server/limit.ts";
import { buildServer } from "../src/server/node.ts";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";

/** A connection's peer as @hono/node-server gives it (c.env.incoming.socket). */
const from = (remoteAddress?: string) => (remoteAddress === undefined ? undefined : { incoming: { socket: { remoteAddress } } });

function limited(options: RateLimitOptions = {}) {
  const app = new Hono();
  app.use("/auth/*", rateLimit(options));
  app.post("/auth/login", (c) => c.json({ ok: true }));
  app.get("/auth/me", (c) => c.json({ user: null }));
  app.get("/who", (c) => c.text(clientAddress(c)));
  return app;
}

const post = (app: Hono, peer?: string, headers: Record<string, string> = {}) =>
  app.request("http://127.0.0.1/auth/login", { method: "POST", headers }, from(peer));

describe("isLoopback", () => {
  it("knows this machine's addresses, IPv4, IPv6 and mapped", () => {
    for (const a of ["127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1", "::FFFF:127.0.0.1"]) expect(isLoopback(a)).toBe(true);
    for (const a of [undefined, "", "10.0.0.1", "192.168.1.2", "::ffff:10.0.0.1", "2001:db8::1", "1127.0.0.1"]) expect(isLoopback(a)).toBe(false);
  });
});

describe("clientBlock", () => {
  it("counts an IPv6 address with its /64, however it is written, and an IPv4 one alone", () => {
    for (const a of ["2001:db8:0:7::1", "2001:DB8::7:ffff:1:2:3", "2001:0db8:0000:0007:1:2:3:4", "2001:db8:0:7::1%eth0", "2001:db8:0:7::10.0.0.1"]) expect(clientBlock(a)).toBe("2001:db8:0:7::/64");
    expect(clientBlock("2001:db8:0:8::1")).toBe("2001:db8:0:8::/64");
    expect(clientBlock("::1")).toBe("0:0:0:0::/64");
    expect(clientBlock("1.2.3.4")).toBe("1.2.3.4");
    expect(clientBlock("::ffff:1.2.3.4")).toBe("1.2.3.4");
  });

  it("leaves what is not an address as it is", () => {
    for (const a of ["loopback", "unknown", "1::2::3", "1:2:3", "1:2:3:4:5:6:7:8:9", "12345::1", ":::"]) expect(clientBlock(a)).toBe(a);
  });

  it("is what the limit counts by: another address of the same /64 is the same client", async () => {
    const app = limited({ max: 1 });
    expect((await post(app, "2001:db8:0:7::1")).status).toBe(200);
    expect((await post(app, "2001:db8:0:7:a:b:c:d")).status).toBe(429);
    expect((await post(app, "2001:db8:0:8::1")).status).toBe(200);
  });
});

describe("clientAddress, loopback-aware", () => {
  const who = async (peer: string | undefined, headers: Record<string, string> = {}) =>
    (await limited().request("http://127.0.0.1/who", { headers }, from(peer))).text();

  it("takes a peer that is not the loopback as it is, its headers ignored", async () => {
    expect(await who("10.0.0.5", { "x-forwarded-for": "1.2.3.4", "cf-connecting-ip": "5.6.7.8" })).toBe("10.0.0.5");
  });

  it("behind a local proxy, takes the last X-Forwarded-For entry, never the CF-Connecting-IP a visitor can write", async () => {
    expect(await who("127.0.0.1", { "cf-connecting-ip": "5.6.7.8", "x-forwarded-for": "1.2.3.4" })).toBe("1.2.3.4");
    expect(await who("127.0.0.1", { "cf-connecting-ip": "5.6.7.8" })).toBe("loopback");
    expect(await who("::1", { "x-forwarded-for": "9.9.9.9, 1.2.3.4" })).toBe("1.2.3.4");
    expect(await who("127.0.0.1", { "x-forwarded-for": "2001:db8::7" })).toBe("2001:db8::7");
  });

  it("behind two local proxies, passes over the one that names the other", async () => {
    expect(await who("127.0.0.1", { "x-forwarded-for": "9.9.9.9, 1.2.3.4, 127.0.0.1" })).toBe("1.2.3.4");
    expect(await who("127.0.0.1", { "x-forwarded-for": "127.0.0.1" })).toBe("loopback");
    expect(await who("127.0.0.1", { "x-forwarded-for": "9.9.9.9, junk, ::1" })).toBe("loopback");
  });

  it("puts this machine's own requests, and a header that is not an address, in the bucket loopback", async () => {
    expect(await who("127.0.0.1")).toBe("loopback");
    expect(await who("127.0.0.1", { "x-forwarded-for": "1.2.3.4, <script>" })).toBe("loopback");
    expect(await who("127.0.0.1", { "cf-connecting-ip": "x".repeat(80) })).toBe("loopback");
  });

  it("on Workers (no peer), CF-Connecting-IP, else unknown", async () => {
    expect(await who(undefined, { "cf-connecting-ip": "5.6.7.8", "x-forwarded-for": "1.2.3.4" })).toBe("5.6.7.8");
    expect(await who(undefined, { "x-forwarded-for": "1.2.3.4" })).toBe("unknown");
  });

  it("reads the peer from the Node server's socket only", () => {
    const app = new Hono();
    let seen: (string | undefined)[] = [];
    app.get("/", (c) => {
      seen.push(peerAddress(c));
      return c.text("ok");
    });
    return Promise.all([app.request("/", {}, from("10.1.1.1")), app.request("/")]).then(() => {
      expect(seen.sort()).toEqual(["10.1.1.1", undefined].sort());
      seen = [];
    });
  });
});

describe("rateLimit", () => {
  it("answers 429 with Retry-After past max in a window, per client", async () => {
    let t = 1_000_000;
    const app = limited({ max: 3, windowMs: 60_000, now: () => t });
    for (let i = 0; i < 3; i++) {
      const res = await post(app, "10.0.0.1");
      expect(res.status).toBe(200);
      expect(res.headers.get("RateLimit-Remaining")).toBe(String(2 - i));
      expect(res.headers.get("RateLimit-Limit")).toBe("3");
    }
    const blocked = await post(app, "10.0.0.1");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("60");
    expect(blocked.headers.get("RateLimit-Remaining")).toBe("0");
    expect(await blocked.json()).toEqual({ error: "too many requests", retryAfter: 60 });
    // Another client has its own count.
    expect((await post(app, "10.0.0.2")).status).toBe(200);
    // The window ends: counted again from zero.
    t += 30_000;
    expect((await post(app, "10.0.0.1")).headers.get("Retry-After")).toBe("30");
    t += 30_000;
    expect((await post(app, "10.0.0.1")).status).toBe(200);
  });

  it("counts the writes by default: a page reading its session passes", async () => {
    const app = limited({ max: 1 });
    expect((await post(app, "10.0.0.1")).status).toBe(200);
    expect((await post(app, "10.0.0.1")).status).toBe(429);
    for (let i = 0; i < 5; i++) expect((await app.request("http://127.0.0.1/auth/me", {}, from("10.0.0.1"))).status).toBe(200);
  });

  it("counts every method with methods all, or the ones named", async () => {
    const all = limited({ max: 1, methods: "all" });
    expect((await all.request("http://127.0.0.1/auth/me", {}, from("10.0.0.1"))).status).toBe(200);
    expect((await all.request("http://127.0.0.1/auth/me", {}, from("10.0.0.1"))).status).toBe(429);
    const gets = limited({ max: 1, methods: ["get"] });
    expect((await post(gets, "10.0.0.1")).status).toBe(200);
    expect((await post(gets, "10.0.0.1")).status).toBe(200);
  });

  it("tells clients behind a local tunnel apart, and this machine's requests share one bucket", async () => {
    const app = limited({ max: 1 });
    expect((await post(app, "127.0.0.1", { "x-forwarded-for": "5.6.7.8" })).status).toBe(200);
    expect((await post(app, "127.0.0.1", { "x-forwarded-for": "5.6.7.9" })).status).toBe(200);
    expect((await post(app, "127.0.0.1", { "x-forwarded-for": "5.6.7.8" })).status).toBe(429);
    expect((await post(app, "127.0.0.1")).status).toBe(200);
    expect((await post(app, "::1")).status).toBe(429);
  });

  it("takes the app's own key", async () => {
    const app = limited({ max: 1, key: (c) => c.req.header("x-user") ?? "-" });
    expect((await post(app, "10.0.0.1", { "x-user": "a" })).status).toBe(200);
    expect((await post(app, "10.0.0.1", { "x-user": "b" })).status).toBe(200);
    expect((await post(app, "10.0.0.2", { "x-user": "a" })).status).toBe(429);
  });

  it("remembers maxKeys clients at most: the ended windows first, then the oldest", async () => {
    let t = 0;
    const app = limited({ max: 1, maxKeys: 2, windowMs: 1000, now: () => t });
    expect((await post(app, "10.0.0.1")).status).toBe(200);
    expect((await post(app, "10.0.0.2")).status).toBe(200);
    // Full: a third client drops the oldest, whose next request starts a new window.
    expect((await post(app, "10.0.0.3")).status).toBe(200);
    expect((await post(app, "10.0.0.1")).status).toBe(200);
    // 10.0.0.3 is still remembered (blocked); once every window ends, the stale ones go first.
    expect((await post(app, "10.0.0.3")).status).toBe(429);
    t = 5000;
    expect((await post(app, "10.0.0.4")).status).toBe(200);
    expect((await post(app, "10.0.0.3")).status).toBe(200);
  });

  it("stops who is refused again and again for the longer window, and nobody else", async () => {
    let t = 0;
    const app = new Hono();
    app.use("/auth/*", rateLimit({ max: 2, windowMs: 1000, refusals: { max: 3, windowMs: 60_000 }, now: () => t }));
    app.post("/auth/login", (c) => c.json({}, c.req.header("x-good") ? 200 : 401));
    const good = { "x-good": "1" };
    // Slow enough for the first limit: one a window. What is let in is no refusal.
    for (let i = 0; i < 3; i++, t += 1000) {
      expect((await post(app, "10.0.0.1", good)).status).toBe(200);
      expect((await post(app, "10.0.0.1")).status).toBe(401);
    }
    const blocked = await post(app, "10.0.0.1", good);
    expect([blocked.status, blocked.headers.get("Retry-After"), blocked.headers.get("RateLimit-Limit")]).toEqual([429, "57", "3"]);
    expect((await post(app, "10.0.0.2", good)).status).toBe(200);
    t = 60_000;
    expect((await post(app, "10.0.0.1", good)).status).toBe(200);
  });

  it("says once a window that a client is stopped, and answers 429 even when that fails", async () => {
    let t = 0;
    const said: string[] = [];
    const app = limited({ max: 1, windowMs: 1000, now: () => t, onBlocked: (c) => { said.push(clientAddress(c)); throw new Error("no store"); } });
    for (let i = 0; i < 4; i++) expect((await post(app, "10.0.0.1")).status).toBe(i ? 429 : 200);
    expect(said).toEqual(["10.0.0.1"]);
    t = 1000;
    for (let i = 0; i < 3; i++) await post(app, "10.0.0.1");
    expect(said).toEqual(["10.0.0.1", "10.0.0.1"]);
  });

  it("refuses a window or a max that is not positive", () => {
    expect(() => rateLimit({ refusals: { max: 0 } })).toThrow(/positive/);
    expect(() => rateLimit({ max: 0 })).toThrow(/positive/);
    expect(() => rateLimit({ windowMs: 0 })).toThrow(/positive/);
  });
});

describe("rateLimit, counted in the store", () => {
  const store = (sql = LIMITS_MIGRATION) => {
    const raw = openSqlite(":memory:");
    raw.exec(sql);
    return sqliteDb(raw);
  };

  it("counts together in every copy of the app, says a stop once, and keeps no address", async () => {
    let t = 1000;
    const db = store(), said: string[] = [];
    const copy = () => limited({ max: 3, windowMs: 1000, db, now: () => t, onBlocked: (c) => void said.push(clientAddress(c)) });
    const [a, b] = [copy(), copy()];
    const seen = [];
    for (const app of [a, b, a, b, a]) seen.push((await post(app, "10.0.0.1")).status);
    expect(seen).toEqual([200, 200, 200, 429, 429]);
    expect(said).toEqual(["10.0.0.1"]);
    expect((await post(b, "10.0.0.2")).status).toBe(200);
    expect(JSON.stringify(await db.all("SELECT * FROM rate_limits"))).not.toContain("10.0.0");
    // The window ends: from zero, its next stop told again, and the other client's row goes.
    t = 2000;
    for (let i = 0; i < 4; i++) await post(a, "10.0.0.1");
    expect(said).toHaveLength(2);
    expect(await db.all("SELECT count FROM rate_limits")).toEqual([{ count: 4 }]);
  });

  it("counts the refusals there too, apart", async () => {
    const db = store();
    const copy = () => {
      const app = new Hono();
      app.use("*", rateLimit({ refusals: { max: 2 }, db }));
      app.post("/auth/login", (c) => c.json({}, 401));
      return app;
    };
    expect([(await post(copy(), "10.0.0.1")).status, (await post(copy(), "10.0.0.1")).status]).toEqual([401, 401]);
    const res = await post(copy(), "10.0.0.1");
    expect([res.status, res.headers.get("RateLimit-Limit")]).toEqual([429, "2"]);
  });

  it("still limits, in memory, when the table is missing, and says so once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const app = limited({ max: 1, db: store("") });
    expect([(await post(app, "10.0.0.1")).status, (await post(app, "10.0.0.1")).status]).toEqual([200, 429]);
    expect(warn.mock.calls.map(([line]) => /LIMITS_MIGRATION.*rate_limits/.test(String(line)))).toEqual([true]);
    warn.mockRestore();
  });
});

describe("buildServer's /auth/* limit", () => {
  const PORT = 8801;
  const host = `127.0.0.1:${PORT}`;
  function server(authLimit?: RateLimitOptions | false) {
    const web = mkdtempSync(join(tmpdir(), "web-kit-limit-"));
    writeFileSync(join(web, "index.html"), "<!doctype html><title>Demo</title>");
    const routes = new Hono();
    routes.post("/auth/login", (c) => c.json({ ok: true }));
    routes.post("/auth/wrong", (c) => c.json({}, 403));
    routes.post("/api/note", (c) => c.json({ ok: true }));
    return buildServer({ routes, port: PORT, webRoot: web, ...(authLimit === undefined ? {} : { authLimit }) });
  }
  const send = (app: Hono, path: string) => app.request(`http://${host}${path}`, { method: "POST", headers: { host } }, from("127.0.0.1"));

  it("is on by default: 20 sign-in writes a minute, with the page's guards on the 429", async () => {
    const app = server();
    for (let i = 0; i < 20; i++) expect((await send(app, "/auth/login")).status).toBe(200);
    const res = await send(app, "/auth/login");
    expect(res.status).toBe(429);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    // Only the sign-in routes.
    for (let i = 0; i < 25; i++) expect((await send(app, "/api/note")).status).toBe(200);
  });

  it("stops 30 refusals an hour, kept when the app changes the rest, and off when it says so", async () => {
    let t = 0;
    const tries = async (app: Hono) => {
      const seen: number[] = [];
      for (let i = 0; i < 31; i++, t += 60_000) seen.push((await send(app, "/auth/wrong")).status);
      return seen;
    };
    const seen = await tries(server({ now: () => t }));
    expect([seen.slice(0, 30).every((s) => s === 403), seen[30]]).toEqual([true, 429]);
    expect((await tries(server({ now: () => t, refusals: false })))[30]).toBe(403);
  });

  it("takes options, or false for none", async () => {
    const strict = server({ max: 1 });
    expect((await send(strict, "/auth/login")).status).toBe(200);
    expect((await send(strict, "/auth/login")).status).toBe(429);
    const none = server(false);
    for (let i = 0; i < 30; i++) expect((await send(none, "/auth/login")).status).toBe(200);
  });
});
