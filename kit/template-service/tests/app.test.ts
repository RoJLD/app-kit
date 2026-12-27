import { buildServer } from "@hub/web-kit/server/node";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";

const PORT = 8999;
const server = buildServer({ routes: createApp(), port: PORT });
const ask = (path: string, host = `127.0.0.1:${PORT}`) => server.request(`http://${host}${path}`, { headers: { host } });

describe("service", () => {
  it("answers the hub's health check on /api/health", async () => {
    const res = await ask("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, app: "{id}" });
  });

  it("serves no file of its folder", async () => {
    for (const path of ["/", "/package.json", "/kit.json"]) expect((await ask(path)).status).toBe(404);
  });

  it("refuses a name that is not this machine's", async () => {
    expect((await ask("/api/health", "elsewhere.example")).status).toBe(403);
  });
});
