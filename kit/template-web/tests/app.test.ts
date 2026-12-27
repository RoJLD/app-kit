import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";

describe("app", () => {
  it("answers the hub's health check on /api/health", async () => {
    const res = await createApp().request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, app: "{id}" });
  });

  it("answers the page's first read, which the page may keep", async () => {
    const res = await createApp().request("/api/hello");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control") ?? "").not.toMatch(/private|no-store/);
    expect(await res.json()).toEqual({ text: "Bonjour" });
  });
});
