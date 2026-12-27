import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { bearerOf, dueLimit, httpSink, ingestRoutes, MAX_DUE, runIngest, sameToken, type Sink } from "../src/ingest/index.ts";

interface Due {
  id: string;
  ref: string;
  cursor: string | null;
}
interface Report {
  sourceId: string;
  entries: string[];
  cursor: string | null;
  error: string | null;
}

/** A sink in memory: the sources due, the reports written. */
function memorySink(sources: Due[]) {
  const reports: Report[] = [];
  const asked: number[] = [];
  const sink: Sink<Due, Report> = {
    async due(limit) {
      asked.push(limit);
      return sources.slice(0, limit);
    },
    async report(r) {
      reports.push(r);
      return { added: r.entries.length };
    },
  };
  return { sink, reports, asked };
}

const failed = (s: Due, error: string): Report => ({ sourceId: s.id, entries: [], cursor: s.cursor, error });

describe("runIngest", () => {
  it("checks each source due and writes its report; a failed check is reported as failed, the cursor kept", async () => {
    const { sink, reports, asked } = memorySink([
      { id: "a", ref: "ok", cursor: null },
      { id: "b", ref: "down", cursor: "c1" },
      { id: "c", ref: "ok", cursor: "c2" },
    ]);
    const r = await runIngest({
      sink,
      limit: 10,
      failed,
      async check(s) {
        if (s.ref === "down") throw new Error("HTTP 503");
        return { sourceId: s.id, entries: ["x", "y"], cursor: "next", error: null };
      },
    });
    expect(asked).toEqual([10]);
    expect(r).toEqual({ checked: 3, added: 4, failed: [{ sourceId: "b", error: "HTTP 503" }] });
    expect(reports[1]).toEqual({ sourceId: "b", entries: [], cursor: "c1", error: "HTTP 503" });
  });

  it("asks 100 sources by default; a thrown non-Error is its text", async () => {
    const { sink, asked, reports } = memorySink([{ id: "a", ref: "x", cursor: null }]);
    const r = await runIngest({
      sink,
      failed,
      check: () => Promise.reject("boom" as unknown as Error),
    });
    expect(asked).toEqual([100]);
    expect(r.failed).toEqual([{ sourceId: "a", error: "boom" }]);
    expect(reports[0]?.error).toBe("boom");
  });

  it("stops when the sink refuses a report", async () => {
    const sink: Sink<Due, Report> = {
      due: async () => [{ id: "a", ref: "x", cursor: null }],
      report: async () => {
        throw new Error("the store is locked");
      },
    };
    await expect(runIngest({ sink, failed, check: async (s) => failed(s, "") })).rejects.toThrow(/locked/);
  });
});

describe("the token", () => {
  it("sameToken compares in full", async () => {
    expect(await sameToken("secret-1", "secret-1")).toBe(true);
    expect(await sameToken("secret-1", "secret-2")).toBe(false);
    expect(await sameToken("", "secret-1")).toBe(false);
  });

  it("bearerOf reads Authorization: Bearer <token>", () => {
    expect(bearerOf("Bearer abc")).toBe("abc");
    expect(bearerOf("Basic abc")).toBeNull();
    expect(bearerOf("Bearer a b")).toBeNull();
    expect(bearerOf(undefined)).toBeNull();
  });

  it("dueLimit is 1 to 500, 100 by default", () => {
    expect(dueLimit(undefined)).toBe(100);
    expect(dueLimit("abc")).toBe(100);
    expect(dueLimit("20")).toBe(20);
    expect(dueLimit("0")).toBe(100);
    expect(dueLimit("-5")).toBe(1);
    expect(dueLimit("9999")).toBe(MAX_DUE);
  });
});

/** The routes over a memory store, behind an app whose error handler answers a bad report 400. */
function api(token: string | undefined, prefix?: string) {
  const reports: Report[] = [];
  const asked: number[] = [];
  const app = new Hono();
  app.onError((err, c) => c.json({ error: err.message, field: "report" }, 400));
  app.route(
    "/",
    ingestRoutes<Due, Report>({
      token,
      ...(prefix ? { prefix } : {}),
      async due(limit) {
        asked.push(limit);
        return [{ id: "a", ref: "r", cursor: null }];
      },
      async report(r) {
        reports.push(r);
        return { added: r.entries.length };
      },
      parse(body) {
        const b = body as Partial<Report>;
        if (typeof b?.sourceId !== "string") throw new Error("sourceId must be a string");
        return { sourceId: b.sourceId, entries: Array.isArray(b.entries) ? b.entries.map(String) : [], cursor: b.cursor ?? null, error: b.error ?? null };
      },
    }),
  );
  return { app, reports, asked };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe("ingestRoutes", () => {
  it("is off without a token: 404", async () => {
    for (const t of [undefined, ""]) {
      const { app } = api(t);
      expect((await app.request("/ingest/due", { headers: auth("x") })).status).toBe(404);
    }
  });

  it("refuses a missing or wrong token: 401", async () => {
    const { app } = api("tok-1");
    expect((await app.request("/ingest/due")).status).toBe(401);
    expect((await app.request("/ingest/due", { headers: auth("tok-2") })).status).toBe(401);
  });

  it("serves the sources due with the limit checked", async () => {
    const { app, asked } = api("tok-1");
    const res = await app.request("/ingest/due?limit=9999", { headers: auth("tok-1") });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: "a", ref: "r", cursor: null }]);
    expect(asked).toEqual([MAX_DUE]);
  });

  it("takes a report the app's parse accepts; refuses a body that is not JSON and a report parse refuses", async () => {
    const { app, reports } = api("tok-1");
    const post = (body: string) => app.request("/ingest/report", { method: "POST", headers: { ...auth("tok-1"), "content-type": "application/json" }, body });
    const ok = await post(JSON.stringify({ sourceId: "a", entries: ["e1"] }));
    expect(await ok.json()).toEqual({ added: 1 });
    expect(reports).toHaveLength(1);
    const notJson = await post("{nope");
    expect(notJson.status).toBe(400);
    expect(await notJson.json()).toEqual({ error: "the body must be JSON", field: "body" });
    const bad = await post(JSON.stringify({ entries: [] }));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/sourceId/);
    expect(reports).toHaveLength(1);
  });

  it("takes another prefix, and refuses one that is not a path", async () => {
    const { app } = api("tok-1", "/api/feed");
    expect((await app.request("/api/feed/due", { headers: auth("tok-1") })).status).toBe(200);
    expect((await app.request("/ingest/due", { headers: auth("tok-1") })).status).toBe(404);
    expect(() => api("t", "ingest")).toThrow(/not a prefix/);
    expect(() => api("t", "/a/../b")).toThrow(/not a prefix/);
  });
});

describe("httpSink", () => {
  it("calls the API with the token, and the sink answers what it answers", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json(url.endsWith("/report") ? { added: 2 } : [{ id: "a" }]);
    }) as unknown as typeof fetch;
    const sink = httpSink("https://radar.example.org/", "tok-1", { fetch: f });
    expect(await sink.due(7)).toEqual([{ id: "a" }]);
    expect(await sink.report({ sourceId: "a" })).toEqual({ added: 2 });
    expect(calls[0]?.url).toBe("https://radar.example.org/ingest/due?limit=7");
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe("Bearer tok-1");
    expect(calls[0]?.init.body).toBeUndefined();
    expect(calls[1]?.init.method).toBe("POST");
    expect((calls[1]?.init.headers as Record<string, string>)["content-type"]).toBe("application/json");
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ sourceId: "a" });
  });

  it("throws on an answer that is not ok, and without a token", async () => {
    const f = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
    await expect(httpSink("https://h", "t", { fetch: f, prefix: "/api/feed" }).due(1)).rejects.toThrow(/HTTP 503 on \/due/);
    expect(() => httpSink("https://h", "")).toThrow(/no token/);
  });

  it("feeds the routes end to end", async () => {
    const { app, reports } = api("tok-1");
    const f = ((url: string, init: RequestInit) => app.request(url, init)) as unknown as typeof fetch;
    const r = await runIngest({
      sink: httpSink<Due, Report>("http://127.0.0.1:8790", "tok-1", { fetch: f }),
      failed,
      check: async (s) => ({ sourceId: s.id, entries: ["n1"], cursor: "c", error: null }),
    });
    expect(r).toEqual({ checked: 1, added: 1, failed: [] });
    expect(reports[0]?.sourceId).toBe("a");
  });
});
