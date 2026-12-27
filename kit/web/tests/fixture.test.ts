// The artifact face's fixture (ADR-059): recorded from an app's API, then replayed read-only by the page.
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { FIXTURE_FORMAT, fixtureFetch, installFixture, isFixture, recordFixture } from "../src/client/fixture.js";

// A small app with the shapes a kit app's API has: a list, one read per item, a query, a 204, a 401, a write.
function app() {
  const a = new Hono();
  const lists = [{ id: "l1", name: "Courses" }, { id: "l 2", name: "Jeux" }];
  let writes = 0;
  a.get("/api/lists", (c) => c.json(lists));
  a.get("/api/lists/:id/entries", (c) => c.json([{ list: c.req.param("id"), title: `entry of ${c.req.param("id")}` }]));
  a.get("/api/search", (c) => c.json({ q: c.req.query("q") }));
  a.get("/api/empty", (c) => c.body(null, 204));
  a.get("/auth/me", (c) => c.json({ error: "signed out" }, 401));
  a.get("/api/page", (c) => c.text("plain text"));
  a.post("/api/events", (c) => { writes++; return c.json({ results: [] }); });
  return { a, writes: () => writes };
}

const fetchOf = (a: Hono) => (input: string, init?: RequestInit) => Promise.resolve(a.request(input, init));

describe("recordFixture", () => {
  it("records each declared read, an each read per item, its status and type, and no write", async () => {
    const { a, writes } = app();
    const f = await recordFixture({
      fetch: fetchOf(a), base: "http://127.0.0.1:1/", at: "2026-12-08T10:00:00Z",
      paths: ["/api/lists", { each: "/api/lists", key: "id", path: "/api/lists/{id}/entries" }, "/api/search?q=a%20b", "/api/empty", "/auth/me", "/api/page", "/api/lists"],
    });
    expect(isFixture(f)).toBe(true);
    expect(f.format).toBe(FIXTURE_FORMAT);
    expect(f.at).toBe("2026-12-08T10:00:00Z");
    expect(f.source).toBe("http://127.0.0.1:1");
    expect(f.entries.map((e) => e.path)).toEqual(["/api/lists", "/api/lists/l1/entries", "/api/lists/l%202/entries", "/api/search?q=a%20b", "/api/empty", "/auth/me", "/api/page"]);
    expect(f.entries.find((e) => e.path === "/auth/me")?.status).toBe(401);
    expect(f.entries.find((e) => e.path === "/api/empty")).toMatchObject({ status: 204, body: "" });
    expect(f.entries[0]?.type).toMatch(/application\/json/);
    expect(f.missed).toEqual([]);
    expect(writes()).toBe(0);
  });

  it("keeps a limit on an each, names a read the network refused, and refuses a malformed path", async () => {
    const { a } = app();
    const f = await recordFixture({ fetch: fetchOf(a), base: "http://x", paths: [{ each: "/api/lists", key: "id", path: "/api/lists/{id}/entries", limit: 1 }] });
    expect(f.entries.map((e) => e.path)).toEqual(["/api/lists", "/api/lists/l1/entries"]);
    const down = await recordFixture({ fetch: () => Promise.reject(new Error("down")), base: "http://x", paths: ["/api/lists", { each: "/api/lists", key: "id", path: "/a/{id}" }] });
    expect(down.entries).toEqual([]);
    expect(down.missed).toEqual(["/api/lists"]);
    const notList = await recordFixture({ fetch: fetchOf(a), base: "http://x", paths: [{ each: "/api/search?q=1", key: "id", path: "/a/{id}" }, { each: "/api/page", key: "id", path: "/b/{id}" }] });
    expect(notList.entries.map((e) => e.path)).toEqual(["/api/search?q=1", "/api/page"]);
    await expect(recordFixture({ fetch: fetchOf(a), base: "http://x", paths: [{ each: "/api/lists" } as never] })).rejects.toThrow(/fixture path/);
  });
});

describe("fixtureFetch", () => {
  it("replays what was recorded, the same status, type and body; an unrecorded read 404; a write 403", async () => {
    const { a, writes } = app();
    const paths = ["/api/lists", { each: "/api/lists", key: "id", path: "/api/lists/{id}/entries" }, "/api/search?q=a", "/api/empty", "/auth/me", "/api/page"];
    const f = await recordFixture({ fetch: fetchOf(a), base: "http://127.0.0.1:1", paths });
    const replay = fixtureFetch(JSON.parse(JSON.stringify(f)), { origin: "https://face.example" });
    for (const e of f.entries) {
      const live = await a.request(e.path);
      const r = await replay(e.path);
      expect(r.status).toBe(live.status);
      expect(await r.text()).toBe(await live.text());
      expect(r.headers.get("content-type")).toBe(live.headers.get("content-type"));
    }
    expect((await replay(new URL("https://face.example/api/lists"))).status).toBe(200);
    expect((await replay(new Request("https://face.example/api/lists"))).status).toBe(200);
    expect((await replay("/api/lists", { method: "HEAD" })).status).toBe(200);
    const miss = await replay("/api/other");
    expect(miss.status).toBe(404);
    expect(await miss.json()).toMatchObject({ error: expect.stringMatching(/pas dans la face/) });
    const w = await replay("/api/events", { method: "POST", body: "{}" });
    expect(w.status).toBe(403);
    expect(await w.json()).toMatchObject({ readOnly: true });
    expect((await replay(new Request("https://face.example/api/events", { method: "DELETE" }))).status).toBe(403);
    expect(writes()).toBe(0);
  });

  it("sends what is out of its scopes or origin to the fallback, else 404; refuses what is not a fixture", async () => {
    const f = { format: FIXTURE_FORMAT, at: "2026-12-08", source: "x", scopes: ["/api/"], entries: [] };
    const seen: string[] = [];
    const replay = fixtureFetch(f, { origin: "https://face.example", fallback: (u) => { seen.push(String(u)); return Promise.resolve(new Response("own")); } });
    expect(await (await replay("/styles.css")).text()).toBe("own");
    expect(await (await replay("https://cdn.jsdelivr.net/api/x")).text()).toBe("own");
    expect(seen).toEqual(["/styles.css", "https://cdn.jsdelivr.net/api/x"]);
    expect((await fixtureFetch(f)("/styles.css")).status).toBe(404);
    expect(() => fixtureFetch({ entries: [] } as never)).toThrow(/not a fixture/);
    expect(isFixture(null)).toBe(false);
  });
});

describe("installFixture", () => {
  it("puts the fixture in the page's fetch, refuses the service worker, shows its badge, and uninstalls", async () => {
    const appended: { textContent: string, remove(): void, removed?: boolean }[] = [];
    const own = (u: unknown) => Promise.resolve(new Response(`own ${String(u)}`));
    const sw = { register: (_: string) => Promise.resolve("registered") };
    const doc = {
      body: { append: (el: never) => appended.push(el) },
      createElement: () => {
        const el = { textContent: "", className: "", attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, remove() { (this as { removed?: boolean }).removed = true; } };
        return el;
      },
      addEventListener: () => undefined,
    };
    const win: Record<string, unknown> = { fetch: own, navigator: { serviceWorker: sw }, document: doc, location: { protocol: "https:", origin: "https://face.example" } };
    const f = { format: FIXTURE_FORMAT, at: "2026-12-08T10:00:00Z", source: "x", scopes: ["/api/"], entries: [{ method: "GET", path: "/api/x", status: 200, type: "application/json", body: '{"a":1}' }] };
    const { uninstall } = installFixture(f, { win });
    expect(win.HUB_FACE).toBe("artifact");
    expect(await (await (win.fetch as typeof fetch)("/api/x")).json()).toEqual({ a: 1 });
    expect(await (await (win.fetch as typeof fetch)("/x.css")).text()).toBe("own /x.css");
    await expect(sw.register("/sw.js")).rejects.toThrow(/service worker/);
    expect(appended[0]?.textContent).toMatch(/Face artefact .* 2026-12-08/);
    uninstall();
    expect(win.fetch).toBe(own);
    expect(await sw.register("/sw.js")).toBe("registered");
    expect(appended[0]?.removed).toBe(true);
  });

  it("waits for the body, and shows no badge when asked", () => {
    const listeners: string[] = [];
    const win: Record<string, unknown> = { document: { body: null, createElement: () => ({ setAttribute() {}, remove() {} }), addEventListener: (t: string) => listeners.push(t) } };
    const f = { format: FIXTURE_FORMAT, at: "2026-12-08", source: "x", scopes: ["/api/"], entries: [] };
    installFixture(f, { win }).uninstall();
    expect(listeners).toEqual(["DOMContentLoaded"]);
    installFixture(f, { win, badge: false });
    expect(listeners).toEqual(["DOMContentLoaded"]);
  });
});
