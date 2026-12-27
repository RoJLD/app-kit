// The server as the page meets it, on invented data: its reads, its card, its files.
import { createHubReads } from "@hub/web-kit/hub/reads";
import { describe, expect, it } from "vitest";
import { hubServer } from "../src/node/serve.ts";
import { inventedReads } from "../tools/demo.ts";
import { PRIVATE } from "./fixtures/invented.ts";

const PORT = {port};
const kept = createHubReads({ reads: inventedReads() });
const server = hubServer({ reads: kept, port: PORT, env: {} });
const get = (path: string, headers: Record<string, string> = {}) => server.request(`http://127.0.0.1:${PORT}${path}`, { headers: { host: `127.0.0.1:${PORT}`, ...headers } });

describe("the server", () => {
  it("answers the hub's health check without reading anything", async () => {
    expect(await (await get("/api/health")).json()).toEqual({ ok: true, app: "{id}" });
    expect(kept.names.map((n) => kept.peek(n).reading)).toEqual(kept.names.map(() => "no"));
  });

  it("gives each read at once, unknown first, then its data, and nothing private", async () => {
    for (const read of kept.names) expect(await (await get(`/api/reads/${read}`)).json()).toMatchObject({ v: 1, data: null });
    await kept.idle();
    for (const read of kept.names) {
      const text = await (await get(`/api/reads/${read}`)).text();
      expect(JSON.parse(text)).toMatchObject({ error: null });
      expect(JSON.parse(text).data).not.toBeNull();
      for (const p of PRIVATE) expect(text).not.toContain(p);
    }
  });

  it("serves its card, and nothing to another site or a proxy", async () => {
    expect(await (await get("/api/hub/card")).json()).toMatchObject({ v: "hub-card-1", id: "{id}", state: { tone: "ok" } });
    for (const path of ["/api/hub/card", `/api/reads/${kept.names[0]}`])
      for (const [header, value] of [["sec-fetch-site", "cross-site"], ["x-forwarded-for", "10.0.0.1"]] as const) expect((await get(path, { [header]: value })).status).toBe(403);
  });

  it("serves the page and every file it names", async () => {
    const page = await (await get("/")).text();
    const files = [...page.matchAll(/(?:src|href)="(\/[^"#]+)"/g)].map((m) => m[1] ?? "").filter((f) => !f.startsWith("/icons/"));
    expect(files.length).toBeGreaterThan(5);
    for (const f of [...files, "/kit/hub-page.js", "/kit/hubs.js", "/kit/reads.js", "/ui/hubs.js"]) expect([f, (await get(f)).status]).toEqual([f, 200]);
  });
});
