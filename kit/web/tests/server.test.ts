import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { API_PREFIXES, cspWith, DEFAULT_CSP, hostOf, isApiPath, originFrom, setSecurityHeaders } from "../src/server/headers.ts";
import { buildServer, hostAllowed, LOOPBACK, portFrom, startServer, type ServerOptions } from "../src/server/node.ts";

const PORT = 8800;

/** A page folder (index.html, sw.js, a manifest, an icon) and a devkit folder. */
function site() {
  const web = mkdtempSync(join(tmpdir(), "web-kit-web-"));
  writeFileSync(join(web, "index.html"), "<!doctype html><title>Demo</title>");
  writeFileSync(join(web, "sw.js"), "self.addEventListener('fetch', () => {});");
  writeFileSync(join(web, "manifest.webmanifest"), '{"name":"Demo","start_url":"/"}');
  mkdirSync(join(web, "icons"));
  writeFileSync(join(web, "icons", "icon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  const devkit = mkdtempSync(join(tmpdir(), "web-kit-devkit-"));
  writeFileSync(join(devkit, "devkit.js"), "export const devkit = true;");
  return { web, devkit };
}

function routes() {
  const app = new Hono<{ Variables: { who: string } }>();
  app.get("/api/health", (c) => c.json({ ok: true }));
  app.get("/auth/me", (c) => c.json({ user: null }));
  return app;
}

function server(extra: Partial<Omit<ServerOptions, "routes">> = {}) {
  const { web, devkit } = site();
  return buildServer({ routes: routes(), port: PORT, webRoot: web, mounts: [{ prefix: "/devkit", dir: devkit }], ...extra });
}

const get = (app: Hono, path: string, host = `127.0.0.1:${PORT}`) => app.request(`http://${host}${path}`, { headers: { host } });

describe("a service's server, with no page", () => {
  it("answers its routes with their guards, and no file of the folder it runs in", async () => {
    const app = buildServer({ routes: routes(), port: PORT, spaFallback: true });
    expect((await get(app, "/api/health")).status).toBe(200);
    for (const path of ["/", "/package.json"]) {
      const res = await get(app, path);
      expect(res.status).toBe(404);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect((await get(app, "/api/health", "evil.example")).status).toBe(403);
  });
});

describe("the Node server's Host check", () => {
  it("answers its loopback names on its own port only", async () => {
    const app = server();
    expect((await get(app, "/api/health")).status).toBe(200);
    expect((await get(app, "/api/health", `localhost:${PORT}`)).status).toBe(200);
    const foreign = await get(app, "/api/health", "evil.example");
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual({ error: "foreign host" });
    expect(foreign.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await get(app, "/", `127.0.0.1:${PORT + 1}`)).status).toBe(403);
    expect((await get(app, "/", "127.0.0.1")).status).toBe(403);
  });

  it("answers no other host unless the app names it (an HTTPS proxy's)", async () => {
    expect(hostAllowed("app.example.ts.net", PORT)).toBe(false);
    expect(hostAllowed(`garden.localhost:${PORT}`, PORT)).toBe(true);
    for (const not of [`garden.localhost:${PORT + 1}`, `a.b.localhost:${PORT}`, `localhost.example.org:${PORT}`, `xlocalhost:${PORT}`, `.localhost:${PORT}`, "garden.localhost"]) expect(hostAllowed(not, PORT)).toBe(false);
    expect(hostAllowed(undefined, PORT)).toBe(false);
    expect(hostAllowed("", PORT)).toBe(false);
    const app = server({ allowedHosts: [hostOf("https://app.example.ts.net")] });
    expect((await get(app, "/api/health", "app.example.ts.net")).status).toBe(200);
    expect((await get(app, "/api/health", "other.example.ts.net")).status).toBe(403);
  });
});

describe("the Node server's page", () => {
  it("serves the page with its guards, and the API without a CSP", async () => {
    const app = server();
    const page = await get(app, "/");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<title>Demo</title>");
    expect(page.headers.get("content-security-policy")).toBe(DEFAULT_CSP);
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    const api = await get(app, "/api/health");
    expect(await api.json()).toEqual({ ok: true });
    expect(api.headers.get("content-security-policy")).toBeNull();
    expect(api.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await get(app, "/auth/me")).headers.get("content-security-policy")).toBeNull();
  });

  it("serves the service worker never cached and the manifest as a manifest", async () => {
    const app = server();
    const sw = await get(app, "/sw.js");
    expect(sw.status).toBe(200);
    expect(sw.headers.get("cache-control")).toBe("no-cache");
    expect((await get(app, "/manifest.webmanifest")).headers.get("content-type")).toContain("application/manifest+json");
    expect((await get(app, "/icons/icon.svg")).status).toBe(200);
  });

  it("has every file asked for again, and answers 304 when it has not changed", async () => {
    const { web, devkit } = site();
    const own = new Hono<{ Variables: { who: string } }>();
    own.get("/api/health", (c) => c.json({ ok: true }));
    own.get("/said", serveStatic({ root: relative(process.cwd(), web), path: "index.html" }));
    own.get("/kept", (c) => c.body("x", 200, { "last-modified": new Date(0).toUTCString(), "cache-control": "private, max-age=60" }));
    const app = buildServer({ routes: own, port: PORT, webRoot: web, mounts: [{ prefix: "/devkit", dir: devkit }] });
    const ask = (path: string, headers: Record<string, string> = {}, method = "GET") =>
      app.request(`http://127.0.0.1:${PORT}${path}`, { method, headers: { host: `127.0.0.1:${PORT}`, ...headers } });
    // The page, a mounted folder, and a file a route of the app sends itself.
    for (const path of ["/", "/sw.js", "/icons/icon.svg", "/devkit/devkit.js", "/said"]) {
      const first = await ask(path);
      expect([path, first.status, first.headers.get("cache-control")]).toEqual([path, 200, "no-cache"]);
      const tag = first.headers.get("etag") ?? "";
      expect(tag).toMatch(/^W\/"/);
      const again = await ask(path, { "if-none-match": `"other", ${tag}` });
      expect([path, again.status, await again.text()]).toEqual([path, 304, ""]);
      expect([again.headers.get("etag"), again.headers.get("cache-control"), again.headers.get("content-length")]).toEqual([tag, "no-cache", null]);
      expect(again.headers.get("content-security-policy")).toBe(first.headers.get("content-security-policy"));
      expect((await ask(path, { "if-none-match": tag }, "HEAD")).status).toBe(304);
    }
    // Changed, then an older file put back: each time the new bytes, even dated before the copy held.
    const page = join(web, "index.html");
    const held = (await ask("/")).headers.get("etag") ?? "";
    writeFileSync(page, "<title>Older</title>");
    utimesSync(page, new Date(1e12), new Date(1e12));
    const older = await ask("/", { "if-none-match": held, "if-modified-since": new Date().toUTCString() });
    expect([older.status, await older.text()]).toEqual([200, "<title>Older</title>"]);
    // Part of a file stays one; an answer that is no file, or that says its own rule, is left alone.
    const part = await ask("/", { range: "bytes=0-6" });
    expect([part.status, await part.text(), part.headers.get("cache-control")]).toEqual([206, "<title>", "no-cache"]);
    expect((await ask("/api/health")).headers.get("cache-control")).toBeNull();
    expect((await ask("/kept")).headers.get("cache-control")).toBe("private, max-age=60");
  });

  it("serves a mounted folder under its prefix", async () => {
    const app = server();
    const dk = await get(app, "/devkit/devkit.js");
    expect(dk.status).toBe(200);
    expect(await dk.text()).toContain("devkit = true");
    expect((await get(app, "/devkit/missing.js")).status).toBe(404);
    expect(() => server({ mounts: [{ prefix: "devkit", dir: "." }] })).toThrow(/mount prefix/);
    expect(() => server({ mounts: [{ prefix: "/a/../b", dir: "." }] })).toThrow(/mount prefix/);
  });

  it("answers 404 for an unknown path, or the page when the app asks for the fallback", async () => {
    expect((await get(server(), "/some/view")).status).toBe(404);
    const spa = await get(server({ spaFallback: true }), "/some/view");
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain("<title>Demo</title>");
  });

  it("refuses a path out of its folders", async () => {
    const app = server();
    expect((await get(app, "/../package.json")).status).toBe(404);
    expect((await get(app, "/devkit/../../package.json")).status).toBe(404);
  });

  it("takes the app's policy and its API prefixes", async () => {
    const csp = cspWith({ "img-src": ["blob:"] });
    const app = server({ csp, apiPrefixes: ["/api/"] });
    expect((await get(app, "/")).headers.get("content-security-policy")).toBe(csp);
    expect((await get(app, "/auth/me")).headers.get("content-security-policy")).toBe(csp);
  });
});

describe("the page's guards", () => {
  it("widens one directive, appends a missing one, and refuses a source that would break out", () => {
    expect(cspWith({ "img-src": ["blob:"] })).toContain("img-src 'self' data: blob:;");
    expect(cspWith({ "img-src": ["data:"] })).toBe(DEFAULT_CSP);
    expect(cspWith({ "media-src": ["'self'"] })).toMatch(/; media-src 'self'$/);
    expect(cspWith({ "img-src": ["x"] }, "img-src 'self';")).toBe("img-src 'self' x");
    expect(() => cspWith({ "img-src": ["blob:; script-src *"] })).toThrow(/not a source/);
    expect(() => cspWith({ "img-src": ["a b"] })).toThrow(/not a source/);
    expect(() => cspWith({ "img src": ["x"] })).toThrow(/not a directive/);
  });

  it("knows the API's paths", () => {
    expect(API_PREFIXES).toEqual(["/api/", "/auth/"]);
    expect(isApiPath("/api/plants")).toBe(true);
    expect(isApiPath("/apiary")).toBe(false);
    const h = new Headers();
    setSecurityHeaders(h, "/x", {});
    expect(h.get("content-security-policy")).toBe(DEFAULT_CSP);
  });

  it("checks an origin: scheme and host, a port at most", () => {
    expect(originFrom("https://plantes.example.ts.net")).toBe("https://plantes.example.ts.net");
    expect(originFrom("http://localhost:8800")).toBe("http://localhost:8800");
    for (const bad of ["https://a.example/app", "https://a.example/", "ftp://a.example", "https://user@a.example", "https://a.example?x", "a.example", ""]) {
      expect(() => originFrom(bad, "PLANTES_ORIGIN"), bad).toThrow(/PLANTES_ORIGIN must be an origin/);
    }
    expect(hostOf("http://localhost:8800")).toBe("localhost:8800");
    expect(hostOf("https://a.example")).toBe("a.example");
  });
});

describe("the port", () => {
  const opts = { envVar: "DEMO_PORT", fallback: 8800, name: "demo" };
  it("comes from --port, else the app's variable, else its default, and refuses a non-port", () => {
    expect(portFrom(["--port", "9001"], { DEMO_PORT: "9002" }, opts)).toBe(9001);
    expect(portFrom([], { DEMO_PORT: "9002" }, opts)).toBe(9002);
    expect(portFrom([], {}, opts)).toBe(8800);
    expect(() => portFrom(["--port", "http"], {}, opts)).toThrow(/demo: not a port: http/);
    expect(() => portFrom(["--port"], {}, opts)).not.toThrow();
    expect(() => portFrom([], { DEMO_PORT: "70000" }, opts)).toThrow(/not a port/);
    expect(() => portFrom([], { DEMO_PORT: "0" }, { envVar: "DEMO_PORT", fallback: 1 })).toThrow(/server: not a port/);
  });
});

/** A port free on the loopback now. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, LOOPBACK, () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

describe("the listening server", () => {
  it("listens on 127.0.0.1 only and answers there with its guards", async () => {
    const port = await freePort();
    const { web } = site();
    const app = buildServer({ routes: routes(), port, webRoot: web });
    const info = await new Promise<{ address: string; port: number }>((resolve) => {
      const s = startServer({ fetch: app.fetch, port }, (i) => resolve(i));
      afterClose.push(() => new Promise((r) => s.close(() => r())));
    });
    expect(info.address).toBe(LOOPBACK);
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(await res.json()).toEqual({ ok: true });
    await Promise.all(afterClose.splice(0).map((f) => f()));
  });
});

const afterClose: (() => Promise<void>)[] = [];
