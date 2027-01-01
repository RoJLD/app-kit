import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { DEFAULT_CSP } from "../src/server/headers.ts";
import { LIMITS_MIGRATION, type RateLimitOptions } from "../src/server/limit.ts";
import { workerEntry } from "../src/server/worker.ts";
import type { D1Like, SqlDb } from "../src/store/db.ts";
import { fakeD1, memoryDb } from "../src/testing.ts";

const dir = mkdtempSync(join(tmpdir(), "web-kit-worker-"));
writeFileSync(join(dir, "0001_init.sql"), "CREATE TABLE hits (n INTEGER); INSERT INTO hits VALUES (41);");

interface DemoEnv {
  DB?: D1Like;
  DEMO_ORIGIN?: string;
}

function demoApp({ db, origin }: { db: SqlDb; origin: string }) {
  const app = new Hono();
  app.get("/api/hits", async (c) => c.json({ origin, hits: await db.first<{ n: number }>("SELECT n FROM hits") }));
  app.get("/", (c) => c.html("<!doctype html><title>Demo</title>"));
  app.get("/env", (c) => c.json({ hasEnv: Boolean(c.env) }));
  app.get("/ws", () => new Response(null, { status: 101 }));
  return app;
}

const worker = workerEntry<DemoEnv>({ originVar: "DEMO_ORIGIN", create: demoApp });
const env = (): DemoEnv => ({ DB: fakeD1(memoryDb(dir)), DEMO_ORIGIN: "https://demo.example.org" });
const req = (path: string) => new Request(`https://demo.example.org${path}`);

describe("the Workers entry", () => {
  it("builds the app over D1 at its checked origin", async () => {
    const res = await worker.fetch(req("/api/hits"), env());
    expect(await res.json()).toEqual({ origin: "https://demo.example.org", hits: { n: 41 } });
  });

  it("adds the page's guards, no CSP on the API", async () => {
    const page = await worker.fetch(req("/"), env());
    expect(page.headers.get("content-security-policy")).toBe(DEFAULT_CSP);
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    const api = await worker.fetch(req("/api/hits"), env());
    expect(api.headers.get("content-security-policy")).toBeNull();
    expect(api.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("passes the environment to the app", async () => {
    expect(await (await worker.fetch(req("/env"), env())).json()).toEqual({ hasEnv: true });
  });

  it("answers nothing without its origin, with a bad origin or without its D1 binding", async () => {
    const none = await worker.fetch(req("/api/hits"), { DB: env().DB });
    expect(none.status).toBe(500);
    expect(await none.json()).toEqual({ error: "DEMO_ORIGIN is not set" });
    const bad = await worker.fetch(req("/api/hits"), { ...env(), DEMO_ORIGIN: "https://demo.example.org/app" });
    expect(bad.status).toBe(500);
    expect(((await bad.json()) as { error: string }).error).toMatch(/DEMO_ORIGIN must be an origin/);
    const noDb = await worker.fetch(req("/api/hits"), { DEMO_ORIGIN: "https://demo.example.org" });
    expect(await noDb.json()).toEqual({ error: "the D1 binding DB is missing" });
  });

  it("reads another binding when told, and passes a WebSocket upgrade through", async () => {
    const w = workerEntry<{ STORE: D1Like; DEMO_ORIGIN: string }>({ originVar: "DEMO_ORIGIN", binding: "STORE", create: demoApp });
    const res = await w.fetch(req("/api/hits"), { STORE: fakeD1(memoryDb(dir)), DEMO_ORIGIN: "https://demo.example.org" });
    expect(res.status).toBe(200);
    const fake = { status: 101 } as Response;
    const ws = workerEntry<DemoEnv>({ originVar: "DEMO_ORIGIN", create: () => ({ fetch: () => fake }) });
    expect(await ws.fetch(req("/ws"), env())).toBe(fake);
  });

  it("limits the sign-in per visitor, every copy counting in D1, and nothing else", async () => {
    writeFileSync(join(dir, "0002_limits.sql"), LIMITS_MIGRATION);
    const shared = env();
    const create = () => {
      const app = new Hono();
      app.post("/auth/login", (c) => c.json({ env: Boolean(c.env) }, 401));
      app.post("/api/note", (c) => c.json({}));
      return app;
    };
    // An isolate each: two entries, one D1.
    const copies = (authLimit?: RateLimitOptions | false) => [0, 1].map(() => workerEntry<DemoEnv>({ originVar: "DEMO_ORIGIN", create, ...(authLimit === undefined ? {} : { authLimit }) }));
    const send = async (w: typeof worker, path = "/auth/login", ip = "203.0.113.7") =>
      (await w.fetch(new Request(`https://demo.example.org${path}`, { method: "POST", headers: { origin: "https://demo.example.org", "cf-connecting-ip": ip } }), shared)).status;
    const [a, b] = copies() as [typeof worker, typeof worker];
    const seen = [];
    for (let i = 0; i < 21; i++) seen.push(await send(i % 2 ? a : b));
    expect([seen.slice(0, 20).every((s) => s === 401), seen[20]]).toEqual([true, 429]);
    expect(await send(a, "/auth/login", "203.0.113.8")).toBe(401);
    expect(await send(a, "/api/note")).toBe(200);
    expect(await send(copies(false)[0]!)).toBe(401);
  });

  it("carries a cron trigger through, and none when the app has none", async () => {
    const seen: string[] = [];
    const w = workerEntry<DemoEnv>({
      originVar: "DEMO_ORIGIN",
      create: demoApp,
      scheduled: async (_e, e) => {
        seen.push(e.DEMO_ORIGIN ?? "");
      },
    });
    await w.scheduled!({}, env(), {});
    expect(seen).toEqual(["https://demo.example.org"]);
    expect(worker.scheduled).toBeUndefined();
  });
});
