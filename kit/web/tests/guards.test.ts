import { mkdtempSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { BODY_MAX, buildServer, startServer, TOO_LARGE } from "../src/server/node.ts";
import { HSTS } from "../src/server/headers.ts";
import { workerEntry } from "../src/server/worker.ts";
import { fakeD1, memoryDb } from "../src/testing.ts";

const PORT = 8800;
const HOST = `127.0.0.1:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), "web-kit-guards-"));
writeFileSync(join(dir, "index.html"), "<!doctype html>");

/** Routes that say how many bytes of body they were given. */
function routes() {
  const app = new Hono();
  app.post("/api/size", async (c) => c.json({ size: (await c.req.arrayBuffer()).byteLength }));
  app.get("/api/things", (c) => c.json([]));
  return app;
}
const build = (bodyMax?: number) => buildServer({ routes: routes(), port: PORT, webRoot: dir, bodyMax, allowedHosts: [HOST, "app.example"] });

/** A body with no declared length, in chunks; `pulled` counts what was read of it. */
function chunked(chunks: number, size: number) {
  const seen = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (seen.pulled === chunks) return controller.close();
      seen.pulled++;
      controller.enqueue(new Uint8Array(size));
    },
  });
  return { body, seen };
}

describe("the largest body", () => {
  it("is refused with 413 by its declared length, the guards on the answer", async () => {
    const res = await build(10).request(`http://${HOST}/api/size`, { method: "POST", headers: { host: HOST, "content-length": "11" }, body: "x".repeat(11) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: TOO_LARGE });
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("passes at the limit, whole", async () => {
    const res = await build(10).request(`http://${HOST}/api/size`, { method: "POST", headers: { host: HOST, "content-length": "10" }, body: "x".repeat(10) });
    expect(await res.json()).toEqual({ size: 10 });
  });

  it("with no declared length, stops reading past the limit, and passes whole within it", async () => {
    const big = chunked(1000, 5);
    const post = (body: ReadableStream) =>
      build(12).request(`http://${HOST}/api/size`, { method: "POST", headers: { host: HOST }, body, duplex: "half" } as RequestInit);
    expect((await post(big.body)).status).toBe(413);
    expect(big.seen.pulled).toBeLessThan(6);
    expect(await (await post(chunked(2, 5).body)).json()).toEqual({ size: 10 });
  });

  it("is 32 MiB by default, and refuses a limit that is not one", async () => {
    expect(BODY_MAX).toBe(33_554_432);
    const ask = (length: number) => build().request(`http://${HOST}/api/size`, { method: "POST", headers: { host: HOST, "content-length": String(length) }, body: "x" });
    expect((await ask(BODY_MAX)).status).toBe(200);
    expect((await ask(BODY_MAX + 1)).status).toBe(413);
    for (const bad of [0, -1, 1.5, Number.NaN]) expect(() => build(bad)).toThrow("bodyMax");
  });

  it("holds on a real socket, a length declared or not", async () => {
    // The Host check asks for PORT; the server listens on any free port, and the client names HOST.
    const server = startServer({ fetch: build(1000).fetch, port: 0 });
    await new Promise<void>((done) => (server.listening ? done() : server.once("listening", done)));
    const { port } = server.address() as AddressInfo;
    const send = (size: number, headers: Record<string, string>) =>
      new Promise<{ status: number; text: string }>((done, fail) => {
        const req = httpRequest({ host: "127.0.0.1", port, path: "/api/size", method: "POST", headers: { host: HOST, ...headers } }, (res) => {
          let text = "";
          res.on("data", (d) => (text += d));
          res.on("end", () => done({ status: res.statusCode ?? 0, text }));
        });
        req.on("error", fail);
        req.end("x".repeat(size));
      });
    try {
      expect(await send(900, { "transfer-encoding": "chunked" })).toEqual({ status: 200, text: '{"size":900}' });
      expect((await send(1100, { "transfer-encoding": "chunked" })).status).toBe(413);
      expect(await send(900, { "content-length": "900" })).toEqual({ status: 200, text: '{"size":900}' });
      expect((await send(1100, { "content-length": "1100" })).status).toBe(413);
    } finally {
      server.close();
    }
  });

  it("holds on Workers too", async () => {
    const worker = workerEntry({ originVar: "O", create: () => routes(), bodyMax: 10 });
    const env = { DB: fakeD1(memoryDb(mkdtempSync(join(tmpdir(), "web-kit-guards-db-")))), O: "https://app.example" };
    const post = (body: BodyInit) => worker.fetch(new Request("https://app.example/api/size", { method: "POST", body, duplex: "half" } as RequestInit), env);
    expect((await post(chunked(50, 5).body)).status).toBe(413);
    expect(await (await post(chunked(2, 5).body)).json()).toEqual({ size: 10 });
  });
});

describe("HTTPS only", () => {
  const hsts = async (headers: Record<string, string>) =>
    (await build().request(`http://${HOST}/api/things`, { headers: { host: "app.example", ...headers } })).headers.get("strict-transport-security");

  it("is asked of the browser when the proxy in front says the visitor came by HTTPS", async () => {
    expect(await hsts({ "x-forwarded-proto": "https" })).toBe(HSTS);
    expect(await hsts({ "x-forwarded-proto": "http, https" })).toBe(HSTS);
  });

  it("is never asked at the plain address of this computer", async () => {
    expect(await hsts({ host: HOST })).toBeNull();
    expect(await hsts({ "x-forwarded-proto": "http" })).toBeNull();
  });

  it("is not asked at an address with a port: the name is shared by every app of the computer", async () => {
    const server = buildServer({ routes: routes(), port: 8830, allowedHosts: ["pc.example:8830"] });
    const res = await server.request("http://127.0.0.1:8830/api/things", { headers: { host: "pc.example:8830", "x-forwarded-proto": "https" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("strict-transport-security")).toBeNull();
  });

  it("is asked on Workers, which answer by HTTPS", async () => {
    const worker = workerEntry({ originVar: "O", create: () => routes() });
    const res = await worker.fetch(new Request("https://app.example/api/things"), { DB: fakeD1(memoryDb(mkdtempSync(join(tmpdir(), "web-kit-guards-db-")))), O: "https://app.example" });
    expect(res.headers.get("strict-transport-security")).toBe(HSTS);
  });
});
