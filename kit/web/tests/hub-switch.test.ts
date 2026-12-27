// The way back between hubs (ADR-2026-12-20-hubs-way-back): the list of hubs, their states and the opening of
// Hub d'apps, through hub.ps1 only, for this PC's own page, its token never in an answer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ExecResult } from "../src/ai/node.ts";
import { serverEnv } from "../src/alone/server.ts";
import { HUB_FOLDER } from "../src/hub/folder.ts";
import { HUB_PLACE, HUBS_PATH, OPEN_PATH, switchRoutes, type SwitchOptions } from "../src/hub/switch.ts";
import { openHub } from "../src/client/hubs.js";

const HOST = "127.0.0.1:8861";
const ORIGIN = `http://${HOST}`;
const SECRET = "tok_" + "aZ09-_".repeat(7);
const LIST = {
  v: 1,
  at: "2026-12-20T10:00:00",
  hubs: [
    { id: "hub", label: "Hub d'apps", url: null, start: null, self: true },
    { id: "atlas", label: "Atlas", url: "http://127.0.0.1:8850/", start: "launch atlas" },
    { id: "gitnexus", label: "Hub de code", url: "http://localhost:4173", start: "brain up gitnexus" },
    { id: "models", label: "Modèles", url: null, start: null, problem: "no open" },
  ],
};
const ok = (o: unknown, code = 0): ExecResult => ({ code, out: `a line before\n${JSON.stringify(o)}\n`, err: "" });

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hub-switch-"));
  mkdirSync(join(root, HUB_FOLDER));
  writeFileSync(join(root, "hub.ps1"), "");
  serve(5555);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const serve = (port: unknown) => writeFileSync(join(root, HUB_FOLDER, "serve-PC.json"), `\uFEFF${JSON.stringify({ port, url: `http://127.0.0.1:${String(port)}/`, token: SECRET })}`);

function setup(answer: (args: readonly string[]) => ExecResult | Promise<ExecResult> = () => ok(LIST), up: Record<string, number> = {}, more: Partial<SwitchOptions> = {}) {
  const calls: { command: string; args: readonly string[]; cwd: string | undefined }[] = [];
  const asked: string[] = [];
  const exec: Exec = async (command, args, o) => {
    calls.push({ command, args, cwd: o.cwd });
    return answer(args);
  };
  const ask = (async (url: string) => {
    asked.push(url);
    if (!(url in up)) throw new TypeError("refused");
    return new Response("x", { status: up[url] ?? 200 });
  }) as unknown as typeof fetch;
  const app = switchRoutes({ env: { HUB_ROOT: root, HUB_MACHINE: "PC", LOCALAPPDATA: root }, platform: "win32", exec, fetch: ask, ...more });
  return { app, calls, asked };
}
const get = (query = "", headers: Record<string, string> = {}) => new Request(`${ORIGIN}${HUBS_PATH}${query}`, { headers: { host: HOST, ...headers } });
const post = (body: unknown = {}, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${OPEN_PATH}`, { method: "POST", headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("who may ask", () => {
  it("refuses another site, a proxy and a form, and runs nothing", async () => {
    const { app, calls } = setup();
    expect((await app.request(get("", { "sec-fetch-site": "cross-site" }))).status).toBe(403);
    expect((await app.request(get("", { "x-forwarded-for": "10.0.0.1" }))).status).toBe(403);
    expect((await app.request(post({}, { origin: "http://evil.test" }))).status).toBe(403);
    const noOrigin = new Request(`${ORIGIN}${OPEN_PATH}`, { method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: "{}" });
    expect((await app.request(noOrigin)).status).toBe(403);
    expect((await app.request(post("place=dev", { "content-type": "application/x-www-form-urlencoded" }))).status).toBe(415);
    expect((await app.request(new Request(`${ORIGIN}${OPEN_PATH}`, { headers: { host: HOST } }))).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("says so when no hub started the app", async () => {
    const { app, calls } = setup(undefined, {}, { env: { HUB_ROOT: "relative", HUB_MACHINE: "PC" } });
    expect((await app.request(get())).status).toBe(503);
    expect(await (await app.request(post())).json()).toEqual({ ok: false, why: "the hub did not start this app" });
    const named = setup(undefined, {}, { env: { HUB_ROOT: root, HUB_MACHINE: "../PC" } });
    expect((await named.app.request(post())).status).toBe(503);
    expect([...calls, ...named.calls]).toEqual([]);
  });
});

describe("the list and the states", () => {
  it("gives hub.ps1's list as it is, asked once in ten minutes", async () => {
    let at = 0;
    const { app, calls } = setup(undefined, {}, { now: () => at });
    const [a, b] = await Promise.all([app.request(get()), app.request(get())]);
    expect(await a.json()).toEqual(LIST);
    expect(await b.json()).toEqual(LIST);
    expect(a.headers.get("cache-control")).toBe("no-store");
    at = 599_999;
    await app.request(get());
    expect(calls).toEqual([{ command: "powershell.exe", cwd: root, args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(root, "hub.ps1"), "hubs", "-Json", "-Machine", "PC"] }]);
    at = 600_000;
    await app.request(get());
    expect(calls).toHaveLength(2);
  });

  it("asks again after a minute a list that came with an error, at once one that did not come", async () => {
    let at = 0;
    let out: ExecResult = { code: 1, out: "error: broken", err: "" };
    const { app, calls } = setup(() => out, {}, { now: () => at });
    expect((await app.request(get())).status).toBe(502);
    out = ok({ ...LIST, error: "no brain" });
    expect(await (await app.request(get())).json()).toMatchObject({ error: "no brain" });
    at = 59_999;
    await app.request(get());
    expect(calls).toHaveLength(2);
    at = 60_000;
    await app.request(get());
    expect(calls).toHaveLength(3);
  });

  it("says whether each hub answers, Hub d'apps by its port, and nothing for one with no address", async () => {
    const { app, asked } = setup(undefined, { "http://127.0.0.1:5555/": 200, "http://127.0.0.1:8850/": 503 });
    const body = await (await app.request(get("?state=1"))).text();
    expect(JSON.parse(body)).toEqual({ v: 1, states: { hub: true, atlas: false, gitnexus: false }, says: {} });
    expect(asked.sort()).toEqual(["http://127.0.0.1:5555/", "http://127.0.0.1:8850/", "http://localhost:4173"]);
    expect(body).not.toContain(SECRET);
  });

  it("says what the card of a hub of this PC says, asked once it answers, however many hubs there are", async () => {
    const hubs = [...Array.from({ length: 12 }, (_, i) => ({ id: `h${i}`, url: `http://127.0.0.1:${9000 + i}/page?a=1` })), { id: "far", url: "https://pc.test/" }];
    const card = JSON.stringify({ v: "hub-card-1", state: { tone: "ok", text: "À jour" }, waiting: 2 });
    const bodies: Record<string, string> = { "http://127.0.0.1:9000/api/hub/card": card, "http://127.0.0.1:9011/api/hub/card": card, "http://127.0.0.1:9001/api/hub/card": "<html>", "http://127.0.0.1:9002/api/hub/card": card + " ".repeat(5000) };
    const asked: string[] = [];
    const fetched = (async (url: string) => {
      asked.push(url);
      if (url.startsWith("http://127.0.0.1:9004")) throw new TypeError("refused");
      return url.endsWith("/api/hub/card") ? new Response(bodies[url] ?? "", { status: bodies[url] ? 200 : 404 }) : new Response("x");
    }) as unknown as typeof fetch;
    const { app } = setup(() => ok({ v: 1, hubs }), {}, { fetch: fetched });
    const { states, says } = await (await app.request(get("?state=1"))).json();
    expect(Object.keys(states)).toHaveLength(13);
    expect(states).toMatchObject({ h0: true, h4: false, h11: true, far: true });
    expect(says).toEqual({ h0: "À jour · 2 en attente", h11: "À jour · 2 en attente" });
    expect(asked).not.toContain("http://127.0.0.1:9004/api/hub/card");
    expect(asked).not.toContain("https://pc.test/api/hub/card");
  });

  it("finds Hub d'apps in the folder the hub names, else in the usual one: started with Windows, by the icon, after an update", async () => {
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "serve-PC.json"), JSON.stringify({ port: 6666 }));
    const asked = async (env: Record<string, string>) => {
      const s = setup(undefined, {}, { env: { HUB_ROOT: root, HUB_MACHINE: "PC", LOCALAPPDATA: root, ...env } });
      await s.app.request(get("?state=1"));
      return s.asked;
    };
    expect(await asked({ HUB_CACHE: elsewhere })).toContain("http://127.0.0.1:6666/");
    for (const env of [{}, { HUB_CACHE: "" }, { HUB_CACHE: "elsewhere" }] as Record<string, string>[]) expect(await asked(env)).toContain("http://127.0.0.1:5555/");
    // What the app's own update leaves of the hub's variables: none of these.
    expect(serverEnv({ HUB_CACHE: elsewhere, HUB_ROOT: root, LOCALAPPDATA: root })).toEqual({ LOCALAPPDATA: root });
  });

  it("says Hub d'apps down with no server file, or one that names no port", async () => {
    for (const port of ["5555/@evil", 0, null]) {
      serve(port);
      const { app, asked } = setup();
      expect((await (await app.request(get("?state=1"))).json()).states.hub).toBe(false);
      expect(asked).not.toContainEqual(expect.stringContaining("evil"));
    }
    rmSync(join(root, HUB_FOLDER), { recursive: true });
    expect((await (await setup().app.request(get("?state=1"))).json()).states.hub).toBe(false);
  });

  it("never asks an address off the loopback and https, nor waits for a silent one", async () => {
    const hubs = ["http://192.168.1.4/", "file:///c:/x", "http://localhost@evil.test/", "https://pc.test/"].map((url, i) => ({ id: `h${i}`, url }));
    const { app, asked } = setup(() => ok({ v: 1, hubs }), { "https://pc.test/": 302 });
    expect((await (await app.request(get("?state=1"))).json()).states).toEqual({ h3: true });
    expect(asked).toEqual(["https://pc.test/"]);
    const silent = ((_: string, o: { signal: AbortSignal }) => new Promise((_, no) => o.signal.addEventListener("abort", () => no(new Error("aborted"))))) as unknown as typeof fetch;
    const slow = setup(undefined, {}, { fetch: silent, probeMs: 30 });
    expect((await (await slow.app.request(get("?state=1"))).json()).states.atlas).toBe(false);
  });
});

describe("the way back", () => {
  it("opens Hub d'apps at its home or at one of its places, by fixed arguments", async () => {
    const { app, calls } = setup((args) => ok({ ok: true, window: args.includes("machine/DESK-1") ? "focused" : "opened", place: null }));
    expect(await (await app.request(post())).json()).toEqual({ ok: true, window: "opened" });
    expect(await (await app.request(post({ place: "machine/DESK-1", url: "http://evil.test" }))).json()).toEqual({ ok: true, window: "focused" });
    expect(calls.map((c) => c.args.slice(5))).toEqual([
      [join(root, "hub.ps1"), "open", "-Json", "-Machine", "PC"],
      [join(root, "hub.ps1"), "open", "machine/DESK-1", "-Json", "-Machine", "PC"],
    ]);
  });

  it("takes no free address: only a route of Hub d'apps", async () => {
    const { app, calls } = setup();
    for (const place of ["http://evil.test", "//evil.test", "accueil#x", "app/../x", "app/", "machine/a b", "-DryRun", "Accueil", "app/x\n", "x", 1, null, ["dev"], { a: 1 }]) {
      const res = await app.request(post({ place }));
      // (null is no place: the home)
      if (place === null) continue;
      expect([place, res.status]).toEqual([place, 400]);
    }
    for (const body of ["null", "{", '"dev"']) expect((await app.request(post(body))).status).toBe(400);
    expect(calls).toHaveLength(1);
    for (const place of ["accueil", "catalogue", "atlas", "reglages", "labo", "dev", "app/radar", "machine/server-1"]) expect(place).toMatch(HUB_PLACE);
  });

  it("never lets the page's token through, whatever hub.ps1 prints", async () => {
    const leaks: ExecResult[] = [
      { code: 0, out: `hub page open: http://127.0.0.1:5555/#k=${SECRET}\n{"ok":true,"window":"http://x/#k=${SECRET}","url":"http://127.0.0.1:5555/#k=${SECRET}"}`, err: SECRET },
      { code: 1, out: JSON.stringify({ ok: false, why: `no answer at http://127.0.0.1:5555/#k=${SECRET}` }), err: SECRET },
      { code: 1, out: `error #k=${SECRET}`, err: SECRET },
    ];
    for (const r of leaks) {
      const res = await setup(() => r).app.request(post());
      const text = (await res.text()) + JSON.stringify([...res.headers]);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain("#k=" + SECRET.slice(0, 8));
      expect(res.status).toBe(r.code ? 502 : 200);
    }
  });

  it("says why it did not open, and opens one at a time", async () => {
    expect(await (await setup(() => ok({ ok: false, why: "not a place of the hub page: app/none" }, 1)).app.request(post({ place: "app/none" }))).json()).toEqual({ ok: false, why: "not a place of the hub page: app/none" });
    expect(await (await setup(() => ({ code: -1, out: "", err: "", timedOut: true })).app.request(post())).json()).toEqual({ ok: false, why: "the hub did not answer in 60 s" });
    let running = 0;
    let most = 0;
    const { app } = setup(async () => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return ok({ ok: true, window: "opened" });
    });
    await Promise.all([app.request(post()), app.request(post()), app.request(post())]);
    expect(most).toBe(1);
  });
});

describe("the page's call", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("answers nothing once open, else the reason in words", async () => {
    const sent: unknown[] = [];
    const answer = (r: () => Response | Promise<Response>) => vi.stubGlobal("fetch", async (url: string, o: RequestInit) => (sent.push([url, o.method, o.body]), r()));
    answer(() => Response.json({ ok: true, window: "focused" }));
    expect(await openHub()).toBe("");
    expect(await openHub("machine/DESK-1")).toBe("");
    expect(sent).toEqual([["/api/hub/open", "POST", "{}"], ["/api/hub/open", "POST", '{"place":"machine/DESK-1"}']]);
    answer(() => Response.json({ ok: false, why: "no hub" }, { status: 502 }));
    expect(await openHub()).toBe("Hub d'apps ne s'est pas ouvert : no hub");
    answer(() => Promise.reject(new TypeError("down")));
    expect(await openHub()).toMatch(/ce serveur ne répond pas/);
  });
});
