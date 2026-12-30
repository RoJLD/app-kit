// A hub's reads (ADR-2026-12-26-hub-reads): the last answer at once, an unknown said to be unknown, a program that fails,
// hangs or is missing put into a code, and a page's own request only.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExecResult } from "../src/ai/node.ts";
import { brainCommand, createHubReads, hubCommand, hubReadRoutes, jsonCommand, jsonOf, ReadFailure, rowsOf } from "../src/hub/reads.ts";

const dirs: string[] = [];
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "hub-reads-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const said = (r: Partial<ExecResult>) => async (): Promise<ExecResult> => ({ code: 0, out: "", err: "", ...r });
const code = (p: Promise<unknown>) => p.then(() => "none", (e: ReadFailure) => `${e.code}${e.detail === null ? "" : ` ${e.detail}`}`);

describe("the reads", () => {
  it("gives what it has at once, and reads behind it", async () => {
    let n = 0;
    const reads = createHubReads({ reads: { trials: { program: "p", run: async () => ({ n: ++n, secret: "s" }), shape: (d) => ({ n: (d as { n: number }).n }) } } });
    expect(reads.ask("trials")).toMatchObject({ at: null, data: null, reading: "queued" });
    expect(reads.state()).toEqual({ tone: "busy", text: "Première lecture en cours" });
    await reads.idle();
    expect(reads.ask("trials")).toMatchObject({ data: { n: 1 }, reading: "no", error: null });
    expect(reads.state()).toEqual({ tone: "ok", text: "À jour" });
  });

  it("keeps the last answer through a failure and a restart, cut down to its shape", async () => {
    const dir = folder();
    let fail = false;
    let clock = Date.parse("2026-05-01T08:00:00Z");
    const make = () => createHubReads({ dir, now: () => clock, reads: { trials: { program: "p", freshMs: 1000, run: async () => { if (fail) throw new ReadFailure("exit", 2); return { kept: 1, secret: "s" }; }, shape: (d) => ({ kept: (d as { kept: number }).kept }) } } });
    const first = make();
    first.ask("trials");
    await first.idle();
    expect(readFileSync(join(dir, "trials.json"), "utf8")).not.toContain("secret");
    const second = make();
    expect(second.peek("trials").data).toEqual({ kept: 1 });
    fail = true;
    clock += 5000;
    second.ask("trials");
    await second.idle();
    expect(second.peek("trials")).toMatchObject({ data: { kept: 1 }, error: { code: "exit", detail: 2 } });
    expect(second.state()).toEqual({ tone: "bad", text: "Une lecture a échoué" });
    clock += 3 * 86_400_000;
    expect(make().state()).toEqual({ tone: "bad", text: "Lu il y a 3 j" });
  });

  it("lets a slow read rest, and does not double one that waits", async () => {
    let clock = 0;
    let n = 0;
    const reads = createHubReads({ now: () => clock, reads: { slow: { program: "p", freshMs: 1000, run: async () => { n++; clock += 60_000; return {}; }, shape: (d) => d } } });
    reads.again("slow");
    reads.again("slow");
    await reads.idle();
    clock += 200_000;
    reads.ask("slow");
    await reads.idle();
    expect(n).toBe(1);
    clock += 40_000;
    reads.ask("slow");
    await reads.idle();
    expect(n).toBe(2);
  });

  it("refuses a name that is not a read's", () => {
    expect(() => createHubReads({ reads: { "../x": { program: "p", run: async () => 0, shape: (d) => d } } })).toThrow(/not a read's name/);
    expect(() => createHubReads({ reads: {} }).peek("constructor")).toThrow(/no read/);
  });
});

describe("the programs", () => {
  it("puts what went wrong into a code", async () => {
    expect(await code(jsonCommand("x", [], { exec: said({ code: -1, err: "ENOENT" }) })())).toBe("missing");
    expect(await code(jsonCommand("x", [], { exec: said({ code: 3 }) })())).toBe("exit 3");
    expect(await code(jsonCommand("x", [], { exec: said({ timedOut: true }), timeoutMs: 5000 })())).toBe("timeout 5");
    expect(await code(jsonCommand("x", [], { exec: () => new Promise(() => undefined), timeoutMs: 1, graceMs: 5 })())).toBe("timeout 0");
    expect(await code(jsonCommand("x", [], { exec: said({ out: "hello" }) })())).toBe("unreadable");
  });

  it("reads past a warning printed before the document", () => {
    expect(jsonOf('\u001b[33;1mWARNING: no machine file\u001b[0m\n[\n {"a": 1}\n]\n')).toEqual([{ a: 1 }]);
    expect(() => rowsOf({}, "a list")).toThrow(ReadFailure);
  });

  it("asks the hub that started it, for this machine", async () => {
    const root = folder();
    writeFileSync(join(root, "hub.ps1"), "");
    const seen: string[][] = [];
    const exec = async (command: string, args: readonly string[]): Promise<ExecResult> => { seen.push([command, ...args]); return { code: 0, out: "[]", err: "" }; };
    const env = { HUB_ROOT: root, HUB_MACHINE: "PC-1" };
    expect(await hubCommand(["status"], { env, exec, platform: "linux" })()).toEqual([]);
    expect(seen).toEqual([["pwsh", "-NoProfile", "-NonInteractive", "-File", join(root, "hub.ps1"), "status", "-Json", "-Machine", "PC-1"]]);
    expect(await code(hubCommand(["status"], { env: {}, exec })())).toBe("hub");
    expect(await code(hubCommand(["status"], { env: { ...env, HUB_MACHINE: "a b" }, exec })())).toBe("hub");
  });
});

describe("the routes", () => {
  const reads = () => createHubReads({ reads: { trials: { program: "p", run: async () => ({}), shape: (d) => d } } });
  const host = { host: "127.0.0.1:8940" };
  it("answers this PC's page, and nothing else", async () => {
    const app = hubReadRoutes(reads());
    const kept = createHubReads({ dir: folder(), reads: { trials: { program: "p", run: async () => ({}), shape: (d) => d } } });
    // (the page keeps in the browser what the server keeps on the disk, and nothing else)
    expect((await hubReadRoutes(kept).request("http://127.0.0.1:1/api/reads/trials", { headers: { host: "127.0.0.1:1" } })).headers.get("cache-control")).toBe("no-cache");
    await kept.idle();
    const at = (path: string, init: RequestInit = {}) => app.request(`http://127.0.0.1:8940${path}`, { ...init, headers: { ...host, ...(init.headers as Record<string, string>) } });
    const ok = await at("/api/reads/trials");
    expect([ok.status, ok.headers.get("cache-control"), ((await ok.json()) as { v: number }).v]).toEqual([200, "no-store", 1]);
    expect((await at("/api/reads/nothing")).status).toBe(404);
    expect((await at("/api/reads/trials", { headers: { "x-forwarded-for": "10.0.0.1" } })).status).toBe(403);
    expect((await at("/api/reads/trials/again", { method: "POST" })).status).toBe(403);
    expect((await at("/api/reads/trials/again", { method: "POST", headers: { origin: "http://127.0.0.1:8940" } })).status).toBe(202);
  });
});

describe("the brain", () => {
  it("runs the brain with fixed arguments, or the command its variable names", async () => {
    const ran: string[][] = [];
    const exec = async (command: string, args: readonly string[]): Promise<ExecResult> => { ran.push([command, ...args]); return { code: 0, out: "a warning\n[1]", err: "" }; };
    expect(await brainCommand(["projects", "--json"], { app: "garden-lab", env: {}, exec })()).toEqual([1]);
    await brainCommand(["projects", "--json"], { app: "garden-lab", env: { GARDEN_LAB_BRAIN_CMD: " other " }, exec })();
    await brainCommand(["projects", "--json"], { app: "garden-lab", env: { GARDEN_LAB_BRAIN_CMD: " " }, exec })();
    expect(ran.map((r) => r[0])).toEqual(["brain", "other", "brain"]);
    expect(ran[0]).toEqual(["brain", "projects", "--json"]);
  });
});
