import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { buildServer, FOREIGN_WRITE, writeAllowed } from "../src/server/node.ts";
import { workerEntry } from "../src/server/worker.ts";
import { fakeD1, memoryDb } from "../src/testing.ts";

const PORT = 8800;
const HOST = `127.0.0.1:${PORT}`;
type H = Record<string, string>;

/** An app in local mode, whose route reads the body as JSON without asking its type, as the apps' do. */
function app(allowedHosts: string[] = []) {
  const web = mkdtempSync(join(tmpdir(), "web-kit-writes-"));
  writeFileSync(join(web, "index.html"), "<!doctype html>");
  const written: unknown[] = [];
  const routes = new Hono();
  routes.get("/api/things", (c) => c.json(written));
  for (const path of ["/api/things", "/auth/logout"]) {
    routes.on(["POST", "PUT", "PATCH", "DELETE"], path, async (c) => {
      written.push(JSON.parse(await c.req.text()));
      return c.json({ ok: true }, 201);
    });
  }
  const server = buildServer({ routes, port: PORT, webRoot: web, allowedHosts });
  const send = (headers: H, method = "POST", path = "/api/things", host = HOST) =>
    server.request(`http://${host}${path}`, { method, headers: { host, ...headers }, body: '{"name":"x"}' });
  return { written, send, server };
}

describe("a write another site's page sent", () => {
  it("is refused on every writing method and route, and nothing is written", async () => {
    const { written, send } = app();
    const evil = { origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "text/plain" };
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const path of ["/api/things", "/auth/logout"]) {
        const res = await send(evil, method, path);
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(await res.json()).toEqual({ error: FOREIGN_WRITE });
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      }
    }
    expect(written).toEqual([]);
  });

  it("is refused from another app of this PC: another port is another origin", async () => {
    const { written, send } = app();
    expect((await send({ origin: "http://127.0.0.1:8801", "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await send({ origin: "http://127.0.0.1:8801" })).status).toBe(403);
    expect((await send({ origin: `http://localhost:${PORT}` })).status).toBe(403);
    expect(written).toEqual([]);
  });

  it("is refused by its Origin alone, for a browser that does not send Sec-Fetch-Site", async () => {
    const { written, send } = app();
    for (const origin of ["https://evil.example", "null", "", `http://${HOST}.evil.example`]) {
      expect((await send({ origin })).status, origin).toBe(403);
    }
    expect(written).toEqual([]);
  });

  it("does not pass on a word it does not know", async () => {
    expect((await app().send({ "sec-fetch-site": "elsewhere", origin: `http://${HOST}` })).status).toBe(403);
  });
});

describe("a write that is the app's own", () => {
  it("passes from the app's page, in a current browser or an older one", async () => {
    const { written, send } = app();
    expect((await send({ origin: `http://${HOST}`, "sec-fetch-site": "same-origin" })).status).toBe(201);
    expect((await send({ origin: `http://${HOST}` })).status).toBe(201);
    // A form of the page under the kit's no-referrer policy: its Origin is null, its Sec-Fetch-Site is not.
    expect((await send({ origin: "null", "sec-fetch-site": "same-origin" })).status).toBe(201);
    expect(written).toHaveLength(3);
  });

  it("passes from the page behind an HTTPS proxy, at the host the app allowed", async () => {
    const host = "app.example.ts.net";
    const { send } = app([host]);
    expect((await send({ origin: `https://${host}`, "sec-fetch-site": "same-origin" }, "POST", "/api/things", host)).status).toBe(201);
    expect((await send({ origin: `https://${host}` }, "POST", "/api/things", host)).status).toBe(201);
    expect((await send({ origin: "https://other.example.ts.net" }, "POST", "/api/things", host)).status).toBe(403);
  });

  it("passes from what is not a browser: a script, a job, the hub", async () => {
    expect((await app().send({ authorization: "Bearer t" })).status).toBe(201);
  });
});

describe("a read", () => {
  it("is answered wherever it was asked from: a link to the app still opens it", async () => {
    const { server } = app();
    const headers = { host: HOST, "sec-fetch-site": "cross-site" };
    expect((await server.request(`http://${HOST}/`, { headers })).status).toBe(200);
    expect((await server.request(`http://${HOST}/api/things`, { headers })).status).toBe(200);
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(writeAllowed(new Request(`http://${HOST}/`, { method, headers })), method).toBe(true);
    }
  });
});

describe("the Workers entry", () => {
  it("refuses the same writes, before it builds the app", async () => {
    let built = 0;
    const entry = workerEntry({
      originVar: "DEMO_ORIGIN",
      create: () => {
        built++;
        return { fetch: () => Response.json({ ok: true }) };
      },
    });
    const migrations = mkdtempSync(join(tmpdir(), "web-kit-migrations-"));
    const env = { DEMO_ORIGIN: "https://demo.example", DB: fakeD1(memoryDb(migrations)) };
    const post = (headers: H) => entry.fetch(new Request("https://demo.example/api/things", { method: "POST", headers }), env);
    const refused = await post({ origin: "https://evil.example" });
    expect(refused.status).toBe(403);
    expect(refused.headers.get("x-content-type-options")).toBe("nosniff");
    expect(built).toBe(0);
    expect((await post({ origin: "https://demo.example", "sec-fetch-site": "same-origin" })).status).toBe(200);
  });
});
