// The app's own switch « Laisser allumée » (ADR-2026-12-16-keep-on-switch): /api/hub/keep reads the hub's
// machine file and changes it through hub.ps1 keep only, on this PC, from the app's own page.
import { beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ExecResult } from "../src/ai/node.ts";
import { hubRequestAllowed, hubRoutes, KEEP_PATH, type HubOptions } from "../src/hub/node.ts";

const HOST = "127.0.0.1:8820";
const ORIGIN = `http://${HOST}`;
let root: string;
const file = () => join(root, "machines", "PC.json");
const write = (garden: object | null, bom = "") => writeFileSync(file(), bom + JSON.stringify({ config_version: 1, apps: garden ? { garden } : {} }));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hub-keep-"));
  mkdirSync(join(root, "machines"));
  writeFileSync(join(root, "hub.ps1"), "");
  write({ root: "E:\\garden" });
});

/** A hub.ps1 stand-in: writes the machine file as the real one does, records each call. */
function fakeHub(answer?: (on: boolean) => ExecResult) {
  const calls: { command: string; args: readonly string[]; cwd: string | undefined }[] = [];
  const exec: Exec = async (command, args, o) => {
    calls.push({ command, args, cwd: o.cwd });
    const on = args.includes("on");
    if (answer) return answer(on);
    write({ root: "E:\\garden", ...(on ? { warm: true } : {}) });
    return { code: 0, out: `built in 2 s\n${JSON.stringify({ app: "garden", keep: on, applied: true, running: true, task: on ? "in place" : null })}\n`, err: "" };
  };
  return { exec, calls };
}
const app = (o: Partial<HubOptions> = {}) => hubRoutes({ app: "garden", env: { HUB_ROOT: root, HUB_MACHINE: "PC" }, platform: "win32", exec: fakeHub().exec, ...o });
const get = (headers: Record<string, string> = {}, host = HOST) => new Request(`http://${host}${KEEP_PATH}`, { headers: { host, ...headers } });
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${KEEP_PATH}`, { method: "POST", headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("the hub's data in another folder (ADR-2026-12-28-hub-data-folder)", () => {
  it("reads the machine file where data-dir.local says; a file that names nothing usable is not passed over", async () => {
    const data = mkdtempSync(join(tmpdir(), "hub-data-"));
    mkdirSync(join(data, "apps")); mkdirSync(join(data, "machines"));
    writeFileSync(join(data, "machines", "PC.json"), JSON.stringify({ apps: { garden: { warm: true } } }));
    const said = async () => (await app().request(get())).json();
    expect(await said()).toEqual({ available: true, on: false });
    writeFileSync(join(root, "data-dir.local"), `\uFEFF${data}\r\n`);
    expect(await said()).toEqual({ available: true, on: true });
    for (const bad of ["", "ailleurs", join(data, "absent"), `${data}\n${data}`]) {
      writeFileSync(join(root, "data-dir.local"), bad);
      expect(await said()).toMatchObject({ available: false });
    }
  });
});

describe("who may ask", () => {
  it("this PC's page; never a public host, another site or a proxy", () => {
    expect(hubRequestAllowed(get())).toBe(true);
    expect(hubRequestAllowed(get({ "sec-fetch-site": "same-origin" }, "localhost:8820"))).toBe(true);
    expect(hubRequestAllowed(get({}, "garden.example.test"))).toBe(false);
    expect(hubRequestAllowed(get({ "sec-fetch-site": "cross-site" }))).toBe(false);
    for (const h of ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip"]) expect(hubRequestAllowed(get({ [h]: "x" }))).toBe(false);
  });

  it("a change needs the page's own Origin", () => {
    expect(hubRequestAllowed(get(), true)).toBe(false);
    expect(hubRequestAllowed(get({ origin: ORIGIN }), true)).toBe(true);
    expect(hubRequestAllowed(get({ origin: "http://evil.test" }), true)).toBe(false);
  });

  it("refuses over HTTP without running anything", async () => {
    const hub = fakeHub();
    const a = app({ exec: hub.exec });
    expect((await a.request(get({ "x-forwarded-for": "10.0.0.1" }))).status).toBe(403);
    expect((await a.request(post({ on: true }, { origin: "http://evil.test" }))).status).toBe(403);
    expect((await a.request(post("on=true", { "content-type": "application/x-www-form-urlencoded" }))).status).toBe(415);
    for (const body of ["{", "null", "[true]", { on: "true" }, { on: 1 }, {}]) expect((await a.request(post(body))).status).toBe(400);
    expect(hub.calls).toEqual([]);
  });
});

describe("GET", () => {
  const read = async (o: Partial<HubOptions> = {}) => (await app(o).request(get())).json();

  it("says what the machine file says, byte order mark or not", async () => {
    expect(await read()).toEqual({ available: true, on: false });
    write({ root: "x", warm: true }, "\uFEFF");
    const res = await app().request(get());
    expect(await res.json()).toEqual({ available: true, on: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
    write({ root: "x", warm: "yes" });
    expect(await read()).toEqual({ available: true, on: false });
  });

  it("is not available without the hub, the machine's file or the app in it", async () => {
    expect((await read({ env: {} })).available).toBe(false);
    expect((await read({ env: { HUB_ROOT: "relative" } })).available).toBe(false);
    expect((await read({ env: { HUB_ROOT: join(root, "gone"), HUB_MACHINE: "PC" } })).available).toBe(false);
    expect((await read({ env: { HUB_ROOT: root, HUB_MACHINE: "OTHER" } })).available).toBe(false);
    expect((await read({ env: { HUB_ROOT: root, HUB_MACHINE: "../PC" } })).available).toBe(false);
    write(null);
    expect((await read()).available).toBe(false);
    expect((await read({ app: "constructor" })).available).toBe(false);
    writeFileSync(file(), "not JSON");
    expect((await read()).available).toBe(false);
  });

  it("takes COMPUTERNAME when the hub gave no machine", async () => {
    expect(await read({ env: { HUB_ROOT: root, COMPUTERNAME: "PC" } })).toEqual({ available: true, on: false });
  });
});

describe("POST", () => {
  it("runs hub.ps1 keep with fixed arguments and answers the state read again", async () => {
    const hub = fakeHub();
    const a = app({ exec: hub.exec });
    const res = await a.request(post({ on: true, app: "other", extra: "; rm" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: true, on: true, logon: "in place", ok: true });
    expect(hub.calls).toEqual([{ command: "powershell.exe", cwd: root, args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(root, "hub.ps1"), "keep", "garden", "on", "-Apply", "-Json", "-Machine", "PC"] }]);
    expect(await (await a.request(post({ on: false }))).json()).toEqual({ available: true, on: false, ok: true });
  });

  it("uses pwsh off Windows", async () => {
    const hub = fakeHub();
    await app({ exec: hub.exec, platform: "linux" }).request(post({ on: true }));
    expect(hub.calls[0]?.command).toBe("pwsh");
    expect(hub.calls[0]?.args).not.toContain("-ExecutionPolicy");
  });

  it("says why the hub refused, with the state as it is", async () => {
    const fail = async (r: ExecResult) => {
      const res = await app({ exec: fakeHub(() => r).exec, timeoutMs: 2000 }).request(post({ on: true }));
      expect(res.status).toBe(502);
      return res.json();
    };
    expect(await fail({ code: 3, out: JSON.stringify({ can: false, why: "no mode server" }), err: "" })).toEqual({ available: true, on: false, ok: false, saved: false, why: "no mode server" });
    expect(await fail({ code: 1, out: "", err: "first\nlast line\n" })).toMatchObject({ ok: false, why: "last line" });
    expect(await fail({ code: -1, out: "{broken", err: "", timedOut: true })).toMatchObject({ ok: false, why: "the hub did not answer in 2 s" });
    expect(await fail({ code: 0, out: "", err: "" })).toMatchObject({ ok: false, why: "exit 0" });
  });

  it("tells a setting saved from the failure that came after it", async () => {
    for (const r of [{ code: 1, out: JSON.stringify({ keep: true, why: "garden did not answer on port 8820" }), err: "" }, { code: -1, out: "", err: "", timedOut: true }]) {
      write({ root: "E:\\garden" });
      const a = app({ exec: async () => (write({ root: "E:\\garden", warm: true }), r) });
      const res = await a.request(post({ on: true }));
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ on: true, ok: false, saved: true, why: expect.stringMatching(/did not answer/) });
    }
  });

  it("remembers the logon task while the app stays on", async () => {
    const hub = fakeHub((on) => (write({ root: "x", ...(on ? { warm: true } : {}) }), { code: 0, out: JSON.stringify({ task: on ? "missing" : null }), err: "" }));
    const a = app({ exec: hub.exec });
    expect(await (await a.request(post({ on: true }))).json()).toEqual({ available: true, on: true, logon: "missing", ok: true });
    expect(await (await a.request(get())).json()).toEqual({ available: true, on: true, logon: "missing" });
    await a.request(post({ on: false }));
    expect(await (await a.request(get())).json()).toEqual({ available: true, on: false });
  });

  it("does nothing without the hub", async () => {
    const hub = fakeHub();
    expect(await (await app({ env: {}, exec: hub.exec }).request(post({ on: true }))).json()).toMatchObject({ available: false });
    expect(hub.calls).toEqual([]);
  });

  it("runs one change at a time, the last click wins", async () => {
    let running = 0;
    let most = 0;
    const hub = fakeHub();
    const slow: Exec = async (c, a, o) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 15));
      running--;
      return hub.exec(c, a, o);
    };
    const a = app({ exec: slow });
    const [, last] = await Promise.all([a.request(post({ on: true })), a.request(post({ on: false }))]);
    expect(most).toBe(1);
    expect(await last.json()).toMatchObject({ on: false, ok: true });
  });
});

it("refuses an id that is not one", () => {
  expect(() => hubRoutes({ app: "../x" })).toThrow(/not an app id/);
});
