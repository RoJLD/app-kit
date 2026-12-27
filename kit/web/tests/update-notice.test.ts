// An app's own updates, said and taken in its page (../src/update/node.ts, ADR-2026-12-26-kit-update-notice):
// what is offered, who may take it, and what the two processes say to each other. The update itself is tried whole in
// update-asked.test.ts.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Exec } from "../src/ai/node.ts";
import { Refused } from "../src/alone/config.ts";
import { beginAsked, endAsked, faultOf, readAsked, VersionMoved, writeAsked } from "../src/alone/progress.ts";
import { createUpdate, NEWS_MAX, UPDATE_PATH, type UpdateAnswer } from "../src/update/node.ts";

const FROM = "a".repeat(40), TO = "b".repeat(40), NEWER = "c".repeat(40);
const HOST = "127.0.0.1:8830";
let root: string, tip: string, news: string[], offline: boolean, signedOnly: boolean, gits: string[][], launched: string[][], logs: string[], clock: number;

const exec: Exec = async (_command, args) => {
  gits.push([...args]);
  const a = args.slice(2); // after « -c credential.interactive=false »
  const ok = (out = "") => ({ code: 0, out, err: "" });
  if (a[0] === "symbolic-ref") return ok("origin/main\n");
  if (a[0] === "fetch") return offline ? { code: 128, out: "", err: "could not resolve host" } : ok();
  if (a.includes("refs/hub/signed")) return { code: signedOnly ? 0 : 1, out: "", err: "" };
  if (a[0] === "rev-parse") return ok(a.includes("--abbrev-ref") ? "main" : a[1] === "HEAD" ? FROM : tip);
  if (a[0] === "log") return ok(news.join("\n"));
  if (a[0] === "show") return ok('{ "app": "garden" }');
  return ok();
};
const make = (more: Partial<Parameters<typeof createUpdate>[0]> = {}) =>
  createUpdate({ root, port: 8830, env: {}, exec, now: () => clock, launch: (args) => { launched.push([...args]); }, log: (l) => logs.push(l), ...more });
type Made = ReturnType<typeof make>;
const get = async (u: Made, headers: Record<string, string> = {}) => (await (await u.routes.request(UPDATE_PATH, { headers: { host: HOST, ...headers } })).json()) as UpdateAnswer;
const post = async (u: Made, headers: Record<string, string> = {}, body: string = JSON.stringify({ to: TO })) => {
  const res = await u.routes.request(UPDATE_PATH, { method: "POST", headers: { host: HOST, origin: `http://${HOST}`, "content-type": "application/json", ...headers }, body });
  return { status: res.status, ...((await res.json()) as { ok: boolean; code?: string; id?: string }) };
};
const put = (path: string, what: unknown) => writeFileSync(join(root, path), JSON.stringify(what));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "update-notice-"));
  for (const d of [".git", "data", "tools"]) mkdirSync(join(root, d));
  put("kit.json", { app: "garden", alone: { port: 8830, store: "data/app.db" } });
  writeFileSync(join(root, "tools", "app.mjs"), "");
  put("data/server.json", { pid: process.pid });
  [tip, news, offline, signedOnly, gits, launched, logs, clock] = [TO, ["A better garden"], false, false, [], [], [], Date.now()];
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

describe("what is offered", () => {
  it("offers the published version with its news, and nothing when it is the one here", async () => {
    const u = make();
    expect(await get(u)).toEqual({ managed: true, offer: null, may: true, last: null });
    await u.look();
    expect(await get(u)).toMatchObject({ offer: { to: TO, news: ["A better garden"], more: false }, may: true });
    news = Array.from({ length: NEWS_MAX + 1 }, (_, i) => `change ${i}`);
    await u.look();
    expect((await get(u)).offer).toMatchObject({ news: news.slice(0, NEWS_MAX), more: true });
    tip = FROM;
    await u.look();
    expect((await get(u)).offer).toBeNull();
    expect(gits.every((a) => a[0] === "-c" && a[1] === "credential.interactive=false")).toBe(true);
  });

  it("offers no unsigned version once the app takes signed ones only, and refuses a page that asks for it", async () => {
    signedOnly = true;
    const u = make();
    await u.look();
    expect((await get(u)).offer).toBeNull();
    expect(await post(u)).toMatchObject({ status: 409, code: "changed" });
    expect(launched).toEqual([]);
  });

  it("leaves an app the hub starts or holds to the hub, and one that cannot update itself alone", async () => {
    const cases: [string, () => void, Record<string, string>][] = [
      ["started by the hub", () => {}, { HUB_ROOT: "C:/hub" }],
      ["linked", () => put("data/alone.json", { hub: "C:/hub" }), {}],
      ["no git", () => rmSync(join(root, ".git"), { recursive: true }), {}],
      ["unreadable kit.json", () => writeFileSync(join(root, "kit.json"), "{"), {}],
    ];
    for (const [name, prepare, env] of cases) {
      prepare();
      gits = [];
      const u = make({ env });
      await u.look();
      expect(await get(u), name).toMatchObject({ managed: false, offer: null, may: false });
      expect(await post(u), name).toMatchObject({ status: 409, code: "unmanaged" });
      expect(gits, name).toEqual([]);
      rmSync(join(root, "data", "alone.json"), { force: true });
      mkdirSync(join(root, ".git"), { recursive: true });
    }
  });

  it("says nothing when it could not look, and stays out of an update's way", async () => {
    const u = make();
    offline = true;
    await u.look();
    expect((await get(u)).offer).toBeNull();
    expect(logs.join()).toContain("could not resolve host");
    offline = false;
    put("data/update.json", { pid: 1 });
    gits = [];
    await u.look();
    expect(gits).toEqual([]);
  });

  it("looks after the start, then once a day, and again the next hour when it could not", async () => {
    vi.useFakeTimers();
    const fetches = () => gits.filter((a) => a.includes("fetch") && a.at(-1) === "main").length;
    const pass = async (ms: number) => { clock += ms; await vi.advanceTimersByTimeAsync(ms); };
    offline = true;
    const stop = make({ firstMs: 1000 }).start();
    expect(gits).toEqual([]);
    await pass(1000);
    expect(fetches()).toBe(1);
    offline = false;
    await pass(3_600_000);
    expect(fetches()).toBe(2);
    for (let i = 0; i < 22; i++) await pass(3_600_000);
    expect(fetches()).toBe(2);
    for (let i = 0; i < 2; i++) await pass(3_600_000);
    expect(fetches()).toBe(3);
    stop();
    for (let i = 0; i < 48; i++) await pass(3_600_000);
    expect(fetches()).toBe(3);
  });
});

describe("who may take it", () => {
  it("runs the app's own command, for the version shown, once", async () => {
    const u = make();
    await u.look();
    const said = await post(u);
    expect(said).toMatchObject({ status: 202, ok: true });
    expect(launched).toEqual([[join(root, "tools", "app.mjs"), "update", "--apply", "--expect", TO, "--port", "8830"]]);
    expect((await get(u)).last).toEqual({ id: said.id, state: "running" });
    expect(await post(u)).toMatchObject({ status: 409, code: "running" });
    expect(launched).toHaveLength(1);
  });

  it("refuses another machine, a proxy, another site, another app of this computer, and a form", async () => {
    const u = make();
    await u.look();
    const refused: Record<string, Record<string, string>> = {
      "a phone by its address": { host: "garden.example.ts.net", origin: "https://garden.example.ts.net" },
      "a proxy that rewrites the host": { "x-forwarded-for": "100.64.0.2" },
      "another site": { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
      "a name made to lead here": { host: "evil.example:8830", origin: "http://evil.example:8830" },
      "another app of this computer": { origin: "http://127.0.0.1:8840", "sec-fetch-site": "same-site" },
      "a page that hides where it is": { origin: "null" },
    };
    for (const [who, headers] of Object.entries(refused)) expect(await post(u, headers), who).toMatchObject({ status: 403, code: "elsewhere" });
    const bare = await u.routes.request(UPDATE_PATH, { method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify({ to: TO }) });
    expect(bare.status).toBe(403);
    expect(await post(u, { "content-type": "text/plain" })).toMatchObject({ status: 415 });
    expect(launched).toEqual([]);
    expect(existsSync(join(root, "data", "update-asked.json"))).toBe(false);
  });

  it("shows a phone the announcement, without the button nor the machine's own words", async () => {
    const u = make();
    await u.look();
    writeAsked(root, { id: "one", to: TO, at: clock, pid: null, state: "back", code: "build", detail: "a folder of this machine" });
    expect((await get(u)).last).toMatchObject({ code: "build", detail: "a folder of this machine" });
    const phone = await get(u, { host: "garden.example.ts.net" });
    expect(phone).toMatchObject({ offer: { to: TO }, may: false });
    expect(phone.last).toEqual({ id: "one", state: "back", code: "build" });
  });

  it("takes no version but the one published now", async () => {
    const u = make();
    await u.look();
    for (const body of ["{", "{}", '{"to":"--apply"}', '{"to":"main"}']) expect(await post(u, {}, body)).toMatchObject({ status: 400 });
    expect(await post(u, {}, JSON.stringify({ to: NEWER }))).toMatchObject({ status: 409, code: "changed" });
    tip = NEWER;
    expect(await post(u)).toMatchObject({ status: 409, code: "changed" });
    expect((await get(u)).offer?.to).toBe(NEWER);
    expect(launched).toEqual([]);
  });

  it("offers no button on a server its own command did not start", async () => {
    put("data/server.json", { pid: process.pid + 1 });
    const u = make();
    await u.look();
    expect(await get(u)).toMatchObject({ offer: { to: TO }, may: false });
    expect(await post(u)).toMatchObject({ status: 409, code: "unmanaged" });
    rmSync(join(root, "data", "server.json"));
    expect((await get(u)).may).toBe(false);
  });

  it("says that the update could not begin", async () => {
    const launches: NonNullable<Parameters<typeof createUpdate>[0]["launch"]>[] = [(_args, failed) => failed("no node"), () => { throw new Error("no node"); }];
    for (const launch of launches) {
      const u = make({ launch });
      await u.look();
      await post(u);
      expect((await get(u)).last).toMatchObject({ state: "refused", code: "other", detail: "no node" });
    }
  });

  it("starts a process of its own, which writes to data/update.log", async () => {
    writeFileSync(join(root, "tools", "app.mjs"), "console.log(process.argv.slice(2).join(' '))");
    const u = createUpdate({ root, port: 8830, env: {}, exec });
    await u.look();
    expect(await post(u)).toMatchObject({ status: 202 });
    await vi.waitFor(() => expect(readFileSync(join(root, "data", "update.log"), "utf8")).toContain(`update --apply --expect ${TO}`), { timeout: 20_000 });
  }, 30_000);
});

describe("what the two processes say to each other", () => {
  const asked = { id: "one", to: TO, at: 1_000_000, pid: null, state: "running" } as const;

  it("goes from the request to its end, and an end stays", () => {
    beginAsked(root);
    endAsked(root, "done");
    expect(readAsked(root)).toBeNull();
    writeAsked(root, asked);
    beginAsked(root);
    expect(readAsked(root, asked.at + 3_000_000)).toMatchObject({ state: "running", pid: process.pid });
    endAsked(root, "back", "start", "x".repeat(5000));
    endAsked(root, "refused", "other");
    expect(readAsked(root)).toMatchObject({ state: "back", code: "start", detail: "x".repeat(1000) });
  });

  it("tells one that was cut: never begun, its process gone, or far too long", () => {
    writeAsked(root, asked);
    expect(readAsked(root, asked.at + 59_000)).toMatchObject({ state: "running" });
    expect(readAsked(root, asked.at + 61_000)).toMatchObject({ state: "refused", code: "cut" });
    writeAsked(root, { ...asked, pid: 2 ** 30 });
    expect(readAsked(root, asked.at + 1000)).toMatchObject({ state: "back", code: "cut" });
    writeAsked(root, { ...asked, pid: process.pid });
    expect(readAsked(root, asked.at + 3 * 3_600_000)).toMatchObject({ state: "back", code: "cut" });
    writeFileSync(join(root, "data", "update-asked.json"), "{");
    expect(readAsked(root)).toBeNull();
  });

  it("names what stopped it", () => {
    expect(faultOf(new VersionMoved("x"))).toBe("changed");
    expect(faultOf(new Refused("x"))).toBe("refused");
    expect(faultOf(new Error("the update failed: the server did not start: no answer"))).toBe("start");
    expect(faultOf(new Error("cmd.exe /d /c pnpm build failed"))).toBe("build");
    expect(faultOf(new Error("disk full"))).toBe("other");
  });
});
