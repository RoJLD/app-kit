// An app that lives alone, tried whole: a real git repo and its clone, a small real server over a real SQLite file. Only
// pnpm is played (its build copies src/server.js to dist/), and the hub (its commands are recorded).
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNTS_MIGRATION } from "../src/accounts/index.ts";
import { execFile, type Exec } from "../src/ai/node.ts";
import { OPENING_MIGRATION, openingStore } from "../src/opening/state.ts";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";
import { hereOf, readConfig, readLink } from "../src/alone/config.ts";
import { dataRoot } from "../src/feeds/index.ts";
import { closeCopies, copiesOf, copyFolder, copyStore, dailyCopy, folderCopiesOf, putBack, putFolderBack } from "../src/alone/copies.ts";
import { runAlone, type AloneOptions } from "../src/alone/index.ts";
import { fetchKit, layKit, readKit } from "../src/alone/kit.ts";
import { closeFolder, privateData } from "../src/alone/private.ts";
import { ensurePython } from "../src/alone/python.ts";
import { runSetup } from "../src/alone/setup.ts";
import { ownProcess, startServer } from "../src/alone/server.ts";
import { certificateFolder, doorPort } from "../src/alone/certificate.ts";
import { freePort } from "./free-port.ts";
import { makeCertificate, putCertificate } from "./certificate.ts";

// The real servers are started and stopped by this machine's own means: Windows tells a process's command line by
// PowerShell, a second or more each time, and makes a folder's junction without the right a symbolic link asks for.
const HERE = process.platform === "win32" ? "win32" : "linux";
if (HERE === "win32") vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const linkFolder = (to: string, at: string) => symlinkSync(to, at, "junction"); // the type is read by Windows alone

// The server: what it says, then what it writes at its start (a migration, as an app's).
const server = (version: string, more = "") => `
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("data/app.db");
db.exec("CREATE TABLE IF NOT EXISTS notes (text TEXT)");
${more}
createServer((q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ ok: true, app: "garden", version: "${version}", hub: process.env.HUB_ROOT ?? null, copies: process.env.HUB_APP_COPIES ?? null })); })
  .listen(Number(process.argv.at(-1)), "127.0.0.1");
`;

let work: string, root: string, port: number, lines: string[], shown: string[], alerts: string[], hubCalls: string[];
let hubConfig: Record<string, string>, hubBroken: string | null, pnpmFails: boolean;
let options: AloneOptions;
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...a], { cwd, encoding: "utf8" }).trim();
const run = (...argv: string[]) => runAlone(root, [...argv, "--port", String(port)], options);
const says = () => lines.join("\n");
const health = async () => (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { version: string; hub: string | null; copies: string | null };
const up = () => health().then(() => true, () => false);
const write = (text: string) => { mkdirSync(join(root, "data"), { recursive: true }); const db = new DatabaseSync(join(root, "data", "app.db")); db.exec("CREATE TABLE IF NOT EXISTS notes (text TEXT)"); db.prepare("INSERT INTO notes VALUES (?)").run(text); db.close(); };
const notes = () => { const db = new DatabaseSync(join(root, "data", "app.db")); try { return db.prepare("SELECT text FROM notes").all().map((r) => r.text); } finally { db.close(); } };
function publish(code: string): string {
  const dev = join(work, "dev");
  writeFileSync(join(dev, "src", "server.js"), code);
  git(dev, "add", "-A");
  git(dev, "commit", "-qm", "A better garden");
  git(dev, "push", "-q", "origin", "main");
  return git(dev, "rev-parse", "HEAD");
}

const exec: Exec = async (command, args, o) => {
  const ok = (out = "") => ({ code: 0, out, err: "", timedOut: false });
  if (command === "pnpm" || command === "cmd.exe") {
    if (pnpmFails) return { code: 1, out: "", err: "no network", timedOut: false };
    if (args.at(-1) === "build") { mkdirSync(join(root, "dist"), { recursive: true }); writeFileSync(join(root, "dist", "server.js"), readFileSync(join(root, "src", "server.js"))); }
    else mkdirSync(join(root, "node_modules"), { recursive: true });
    return ok();
  }
  if (command === "pwsh" || (command === "powershell.exe" && args.includes("-File"))) {
    const a = args.slice(args.indexOf("-File") + 2);
    hubCalls.push(a.join(" "));
    if (hubBroken && a.join(" ").includes(hubBroken)) return { code: 1, out: "error: not here", err: "", timedOut: false };
    const key = a[1] ?? "";
    if (a[0] === "config" && a.includes("-Json")) return ok(JSON.stringify({ key, value: hubConfig[key] ?? null }, null, 2));
    if (a[0] === "config" && a.includes("-Unset")) for (const k of Object.keys(hubConfig)) { if (k.startsWith(key)) delete hubConfig[k]; }
    else if (a[0] === "config") hubConfig[key] = a[2] ?? "";
    return ok();
  }
  return execFile(command, args, o);
};

const brain = process.env.BRAIN_HOME;
beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "alone-"));
  process.env.BRAIN_HOME = join(work, "brain-home"); // where the copies go
  root = join(work, "garden");
  port = await freePort();
  [lines, shown, alerts, hubCalls, hubConfig, hubBroken, pnpmFails] = [[], [], [], [], {}, null, false];
  options = { exec, platform: HERE, say: (l) => lines.push(l), show: (u) => shown.push(u), alert: (t) => alerts.push(t), waitMs: 8000 };
  const dev = join(work, "dev");
  git(work, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(work, "clone", "-q", "origin.git", "dev");
  git(dev, "checkout", "-qB", "main");
  mkdirSync(join(dev, "src"));
  writeFileSync(join(dev, ".gitignore"), "data/\ndist/\nnode_modules/\n");
  writeFileSync(join(dev, "package.json"), '{ "type": "module" }');
  writeFileSync(join(dev, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(dev, "kit.json"), JSON.stringify({ app: "garden", alone: { port: "8830", store: "data/app.db" } }));
  publish(server("one"));
  git(work, "clone", "-q", "origin.git", "garden");
  await exec("pnpm", ["install"], {});
  await exec("pnpm", ["build"], {});
  mkdirSync(join(work, "hub"));
  writeFileSync(join(work, "hub", "hub.ps1"), "");
});
afterEach(async () => {
  await runAlone(root, ["stop", "--port", String(port)], { exec: execFile, say: () => {} });
  const pid = existsSync(join(root, "data", "server.json")) ? (JSON.parse(readFileSync(join(root, "data", "server.json"), "utf8")) as { pid: number }).pid : 0;
  if (pid) try { process.kill(pid); } catch { /* gone */ }
  if (brain === undefined) delete process.env.BRAIN_HOME;
  else process.env.BRAIN_HOME = brain;
  rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // Windows frees a stopped server's files a moment later
});

describe("open, stop and status", () => {
  it("opens the page at a name of the app's own when it says so, but on a Mac", () => {
    const cfg = { ...readConfig(root), app: "garden", port: 8830 };
    expect([hereOf(cfg, "win32"), hereOf({ ...cfg, ownName: true }, "win32"), hereOf({ ...cfg, ownName: true }, "darwin")])
      .toEqual(["http://127.0.0.1:8830", "http://garden.localhost:8830", "http://127.0.0.1:8830"]);
  });

  it("starts the server alone, shows the page, and finds it again the next time", async () => {
    process.env.HUB_ROOT = "/somewhere";
    try { expect(await run("open")).toBe(0); } finally { delete process.env.HUB_ROOT; }
    expect(await health()).toMatchObject({ version: "one", hub: null });
    expect(shown).toEqual([`http://127.0.0.1:${port}/`]);
    const record = readFileSync(join(root, "data", "server.json"), "utf8");
    expect(await run("open", "--no-window")).toBe(0);
    expect(readFileSync(join(root, "data", "server.json"), "utf8")).toBe(record);
    expect(shown).toHaveLength(1);
    await run("status");
    expect(says()).toMatch(/alone[\s\S]*running on/);
    expect(await run("stop")).toBe(0);
    expect(await up()).toBe(false);
    await run("stop");
    expect(says()).toContain("nothing to stop");
    lines.length = 0;
    await run();
    expect(says()).toMatch(/version [0-9a-f]+ \d{4}[\s\S]*stopped/);
  });

  it("hands its server the folder chosen for the copies, which an update started from the page then uses", async () => {
    process.env.HUB_APP_COPIES = join(work, "chosen");
    try {
      write("tomatoes");
      expect(await run("open", "--no-window")).toBe(0);
      expect(readdirSync(join(work, "chosen")).filter((n) => n.endsWith(".db"))).toHaveLength(1);
      expect((await health()).copies).toBe(join(work, "chosen"));
    } finally { delete process.env.HUB_APP_COPIES; }
  });

  it("keeps one copy of the data a day", async () => {
    write("tomatoes");
    await run("open", "--no-window");
    await run("open", "--no-window");
    expect(copiesOf(readConfig(root))).toHaveLength(1);
    lines.length = 0;
    await run("copy");
    expect(copiesOf(readConfig(root))).toHaveLength(2);
    await run("status");
    expect(says()).toContain("2 copies of the data");
  });

  it("opens all the same when the copy fails, and says so", async () => {
    mkdirSync(join(root, "data"), { recursive: true });
    write("x");
    mkdirSync(dirname(readConfig(root).copies), { recursive: true });
    writeFileSync(readConfig(root).copies, "a file in the way");
    expect(await run("open", "--no-window")).toBe(0);
    expect(says()).toContain("NO COPY today");
  });

  it("refuses the port of another program, and the same app started from elsewhere", async () => {
    const serve = (body: string) => new Promise<Server>((ok) => { const s = createServer((_q, r) => r.end(body)).listen(port, "127.0.0.1", () => ok(s)); });
    const close = (s: Server) => new Promise<void>((ok) => { s.closeAllConnections(); s.close(() => ok()); });
    let s = await serve("hello");
    expect(await run("open", "--icon")).toBe(2);
    expect(alerts[0]).toContain("another program uses port");
    await run("status");
    expect(says()).toContain("another program uses port");
    await close(s);
    s = await serve('{"ok":true,"app":"garden"}');
    expect(await run("open")).toBe(2);
    expect(says()).toContain("started from another folder");
    publish(server("two"));
    expect(await run("update", "--apply")).toBe(2);
    expect(says()).toContain("something still answers");
    await close(s);
  });

  it("says why a server does not start", async () => {
    writeFileSync(join(root, "dist", "server.js"), "process.exit(3)");
    expect(await run("open")).toBe(1);
    expect(says()).toContain("it stopped (code 3)");
    writeFileSync(join(root, "dist", "server.js"), "setInterval(() => {}, 1000)");
    options.waitMs = 400;
    expect(await run("open")).toBe(1);
    expect(says()).toContain("no answer in 0 s");
    rmSync(join(root, "dist"), { recursive: true });
    expect(await run("open")).toBe(2);
    expect(says()).toContain("install.ps1 -Alone -Apply");
  });

  // A server that says its own number, and takes its time to answer as a real one does.
  const slow = 'const say = process.pid; await new Promise((r) => setTimeout(r, 1200));';
  const answers = async () => ((await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { version: string }).version;
  const recorded = () => String((JSON.parse(readFileSync(join(root, "data", "server.json"), "utf8")) as { pid: number }).pid);
  const slowServer = () => writeFileSync(join(root, "dist", "server.js"), server("one", slow).replace('version: "one"', "version: String(say)"));

  it("leaves the record of the next server when the one it was starting is killed", async () => {
    slowServer();
    const cfg = readConfig(root, port);
    const first = startServer(cfg, 20_000).then(() => "started", (e: Error) => e.message);
    await vi.waitFor(() => recorded(), { timeout: 20_000, interval: 20 });
    process.kill(Number(recorded()));
    const next = startServer(cfg, 20_000);
    expect(await first).toContain("the server did not start");
    await next;
    expect(recorded()).toBe(await answers());
  });

  it("starts no second server beside the one that is starting, whose record stays", async () => {
    slowServer();
    const cfg = readConfig(root, port);
    const [first, second] = await Promise.allSettled([startServer(cfg, 20_000), startServer(cfg, 20_000)]);
    expect([first.status, second.status]).toEqual(["fulfilled", "rejected"]);
    expect(recorded()).toBe(await answers());
  });

  it("shows no page of a program that takes the port while it waits its turn, and keeps the record of none", async () => {
    mkdirSync(join(root, "data"), { recursive: true });
    const turn = new DatabaseSync(join(root, "data", "server.lock"));
    turn.exec("BEGIN EXCLUSIVE");
    for (const [body, why] of [["hello", "another program uses port"], ['{"ok":true,"app":"garden"}', "started from another folder"]] as const) {
      const opening = run("open");
      await new Promise((r) => setTimeout(r, HERE === "win32" ? 6000 : 800)); // it has seen the port free, and waits
      const s = await new Promise<Server>((ok) => { const made = createServer((_q, r) => r.end(body)).listen(port, "127.0.0.1", () => ok(made)); });
      turn.exec("COMMIT");
      expect(await opening).toBe(2);
      expect(says()).toContain(why);
      expect(shown).toEqual([]);
      await new Promise<void>((ok) => { s.closeAllConnections(); s.close(() => ok()); });
      turn.exec("BEGIN EXCLUSIVE");
    }
    turn.close();
    expect(existsSync(join(root, "data", "server.json"))).toBe(false);
  });

  it("keeps the record of the server that answers when two openings meet, as an icon clicked at the end of an update", async () => {
    slowServer();
    expect(await Promise.all([run("open", "--no-window"), run("open", "--no-window")])).toEqual([0, 0]);
    expect(recorded()).toBe(await answers());
    expect(await run("open", "--no-window")).toBe(0);
    expect(await run("stop")).toBe(0);
    expect(await up()).toBe(false);
  });

  it("keeps the record of the next server when the one being opened is stopped", async () => {
    slowServer();
    const first = run("open", "--no-window");
    await vi.waitFor(() => recorded(), { timeout: 20_000, interval: 20 });
    expect(await run("stop")).toBe(0);
    expect(await run("open", "--no-window")).toBe(0);
    await first;
    expect(recorded()).toBe(await answers());
  });

  it("never takes another program for its own server", async () => {
    const cfg = readConfig(root);
    expect(await ownProcess(cfg)).toBeNull();
    mkdirSync(join(root, "data"), { recursive: true });
    const record = (s: string) => writeFileSync(join(root, "data", "server.json"), s);
    record(JSON.stringify({ pid: process.pid })); // this test's own process
    expect(await ownProcess(cfg)).toBeNull();
    record("not json");
    expect(await ownProcess(cfg)).toBeNull();
    record('{"pid":"1"}');
    expect(await ownProcess(cfg)).toBeNull();
    record(JSON.stringify({ pid: process.pid }));
    const said: Exec = async (c, a) => ({ code: 0, out: `"node.exe" "${join(root, "dist", "server.js").toUpperCase()}" ${c} ${a.length}`, err: "", timedOut: false });
    expect(await ownProcess(cfg, said, "win32")).toBe(process.pid);
    rmSync(join(root, "data", "server.json"));
  });

  it("refuses what it does not know", async () => {
    expect(await run("dance")).toBe(2);
    expect(await run("open", "--fast")).toBe(2);
    expect(await runAlone(root, ["status", "--port", "x"], options)).toBe(2);
    const bad = (kit: unknown) => { writeFileSync(join(root, "kit.json"), JSON.stringify(kit)); return () => readConfig(root); };
    expect(bad({})).toThrow("names no app");
    expect(bad({ app: "garden" })).toThrow('no "alone"');
    expect(bad({ app: "garden", alone: { port: 1, store: "../x.db" } })).toThrow("under data/");
    expect(bad({ app: "garden", alone: { port: 1 } })()).toMatchObject({ port: 1, store: join(root, "data", "app.db") });
  });
});

describe("copies", () => {
  it("drops the old ones, never the newest, and puts one back", () => {
    const cfg = readConfig(root);
    expect(copyStore(cfg)).toBeNull();
    mkdirSync(join(root, "data"), { recursive: true });
    write("old");
    copyStore(cfg, new Date("2026-01-01T10:00:00Z"));
    const kept = copyStore(cfg, new Date("2026-01-02T10:00:00Z")) as string;
    write("new");
    expect(dailyCopy(cfg, new Date("2026-03-01T10:00:00Z"))).toMatch(/app-2026-03-01/);
    expect(copiesOf(cfg)).toHaveLength(1);
    expect(() => putBack(cfg, kept)).toThrow("is gone");
    expect(notes()).toEqual(["old", "new"]);
    putBack(cfg, null);
    expect(existsSync(cfg.store)).toBe(false);
    writeFileSync(cfg.store, "not a database, but long enough to be read as one".repeat(100));
    expect(() => copyStore(cfg)).toThrow("could not be copied");
    expect(readdirSync(cfg.copies).filter((n) => n.endsWith(".part"))).toEqual([]);
  });

  // Windows has no such modes: the folder there has the rights of the one it is in.
  it.skipIf(process.platform === "win32")("are their owner's alone, the older ones too", async () => {
    const cfg = readConfig(root);
    const mode = (...path: string[]) => statSync(join(cfg.copies, ...path)).mode & 0o777;
    expect(closeCopies(cfg)).toBeNull();
    // As the former version left them.
    mkdirSync(join(cfg.copies, "files-2026-01-01T100000000Z", "snapshots"), { recursive: true, mode: 0o755 });
    writeFileSync(join(cfg.copies, "files-2026-01-01T100000000Z", "snapshots", "a.yaml"), "a: 1", { mode: 0o644 });
    writeFileSync(join(cfg.copies, "app-2026-01-01T100000000Z.db"), "old", { mode: 0o644 });
    symlinkSync(join(work, "nowhere"), join(cfg.copies, "elsewhere"));
    await run("status");
    expect(mode()).toBe(0o700);
    expect(mode("files-2026-01-01T100000000Z", "snapshots")).toBe(0o700);
    expect(mode("files-2026-01-01T100000000Z", "snapshots", "a.yaml")).toBe(0o600);
    expect(mode("app-2026-01-01T100000000Z.db")).toBe(0o600);
    rmSync(cfg.copies, { recursive: true });
    write("rent");
    const store = copyStore(cfg) as string;
    expect([mode(), statSync(store).mode & 0o777]).toEqual([0o700, 0o600]);
    mkdirSync(join(work, "wealth"));
    writeFileSync(join(work, "wealth", "group.yaml"), "invented: 1", { mode: 0o644 });
    const folder = copyFolder({ ...cfg, folder: join(work, "wealth") }) as string;
    expect([statSync(folder).mode & 0o777, statSync(join(folder, "group.yaml")).mode & 0o777]).toEqual([0o700, 0o600]);
  });

  it.skipIf(process.platform === "win32")("says it when they cannot be closed, and goes on", async () => {
    mkdirSync(join(root, "data"), { recursive: true });
    mkdirSync(dirname(readConfig(root).copies), { recursive: true });
    writeFileSync(readConfig(root).copies, "not a folder");
    expect(await run("unlink")).toBe(0);
    expect(says()).toContain("may be readable by others");
  });
});

describe("update", () => {
  it("plans, then takes the published version with the data kept, and starts it again", async () => {
    await run("open", "--no-window");
    write("tomatoes");
    await run("update");
    expect(says()).toContain("already up to date");
    const to = publish(server("two", 'db.exec("ALTER TABLE notes ADD COLUMN day TEXT")'));
    expect(await run("update")).toBe(0);
    expect(says()).toContain("A better garden");
    expect(git(root, "rev-parse", "HEAD")).not.toBe(to);
    // The second start of this version would fail on its own ALTER: only the first is asked of it here.
    await run("stop");
    expect(await run("update", "--apply")).toBe(0);
    expect(git(root, "rev-parse", "HEAD")).toBe(to);
    expect(notes()).toEqual(["tomatoes"]);
    expect(copiesOf(readConfig(root))).toHaveLength(1);
    expect(existsSync(join(root, "data", "update.json"))).toBe(false);
    expect(readFileSync(join(root, "node_modules", ".hub-lock.sha256"), "utf8")).toMatch(/^[0-9A-F]{64}\n$/);
    publish(server("three"));
    await run("open", "--no-window").catch(() => {});
    await run("update", "--apply");
    expect(says()).toContain("updated; the data from before");
  });

  it("starts it again when it was running", async () => {
    await run("open", "--no-window");
    publish(server("two"));
    expect(await run("update", "--apply")).toBe(0);
    expect((await health()).version).toBe("two");
  });

  it("brings back the former code and data when the new version does not start", async () => {
    await run("open", "--no-window");
    write("tomatoes");
    const from = git(root, "rev-parse", "HEAD");
    publish(server("two", 'db.exec("DELETE FROM notes"); process.exit(1);'));
    expect(await run("update", "--apply")).toBe(1);
    expect(says()).toContain("the former version and its data are back");
    expect(git(root, "rev-parse", "HEAD")).toBe(from);
    expect(notes()).toEqual(["tomatoes"]);
    expect((await health()).version).toBe("one");
  });

  it("copies the photos kept beside the store, and puts back those a failed version changed or erased", async () => {
    const kit = (beside: unknown) => JSON.stringify({ app: "garden", alone: { port: "8830", store: "data/app.db", beside } });
    writeFileSync(join(work, "dev", "kit.json"), kit(["photos", "sounds"]));
    publish(server("one", "// with photos"));
    git(root, "pull", "-q", "--ff-only");
    await exec("pnpm", ["build"], {});
    write("tomatoes");
    const photos = join(root, "data", "photos"), at = (...p: string[]) => join(photos, ...p);
    mkdirSync(at("home"), { recursive: true });
    writeFileSync(at("home", "one.jpg"), "one");
    writeFileSync(at("home", "two.jpg"), "two");
    publish(server("two", 'const fs = await import("node:fs"); fs.rmSync("data/photos/home/one.jpg"); fs.writeFileSync("data/photos/home/two.jpg", "spoilt"); fs.writeFileSync("data/photos/new.jpg", "new"); process.exit(1);'));
    expect(await run("update", "--apply")).toBe(1);
    expect([readFileSync(at("home", "one.jpg"), "utf8"), readFileSync(at("home", "two.jpg"), "utf8"), readFileSync(at("new.jpg"), "utf8")]).toEqual(["one", "two", "new"]);
    const kept = () => readdirSync(readConfig(root).copies).filter((n) => n.startsWith("beside-"));
    const [first] = kept();
    publish(server("three"));
    expect(await run("update", "--apply")).toBe(0);
    expect(says()).toMatch(/updated; the data from before: .*app-.*\.db and .*beside-/);
    // The last copy alone: photos weigh more than a store.
    expect(kept()).toHaveLength(1);
    expect(kept()[0]).not.toBe(first);
    for (const bad of ["photos", ["../x"], ["bucket"]]) {
      writeFileSync(join(root, "kit.json"), kit(bad));
      expect(() => readConfig(root)).toThrow("alone.beside");
    }
    git(root, "checkout", "-q", "kit.json");
  });

  it("finishes a way back that was cut short before anything else", async () => {
    mkdirSync(join(root, "data"), { recursive: true });
    write("tomatoes");
    const from = git(root, "rev-parse", "HEAD");
    publish(server("two"));
    pnpmFails = true;
    expect(await run("update", "--apply")).toBe(1);
    expect(says()).toMatch(/so did the way back[\s\S]*The data from before is in .*app-/);
    expect(existsSync(join(root, "data", "update.json"))).toBe(true);
    expect(await run("open")).toBe(1); // it cannot yet: it never opens in between
    pnpmFails = false;
    const other = JSON.parse(readFileSync(join(root, "data", "update.json"), "utf8")) as { pid: number };
    writeFileSync(join(root, "data", "update.json"), JSON.stringify({ ...other, pid: process.ppid }));
    expect(await run("open")).toBe(2);
    expect(says()).toContain("an update is running");
    writeFileSync(join(root, "data", "update.json"), JSON.stringify({ ...other, pid: 2 ** 22 + 1 }));
    expect(await run("open", "--no-window")).toBe(0);
    expect(says()).toContain("the version from before the update is back");
    expect(git(root, "rev-parse", "HEAD")).toBe(from);
    expect(notes()).toEqual(["tomatoes"]);
  });

  it("refuses a folder someone works in, and builds through cmd.exe under Windows", async () => {
    publish(server("two"));
    writeFileSync(join(root, "package.json"), "{}");
    expect(await run("update", "--apply")).toBe(2);
    git(root, "commit", "-qam", "mine");
    expect(await run("update")).toBe(2);
    git(root, "reset", "-q", "--hard", "HEAD~1");
    git(root, "checkout", "-qb", "mine");
    expect(await run("update")).toBe(2);
    git(root, "checkout", "-q", "main");
    expect(await run("update")).toBe(0);
    expect(says()).toMatch(/was changed[\s\S]*commits the published version lacks[\s\S]*is on mine/);
    const calls: string[] = [];
    options = { ...options, platform: "win32", exec: (c, a, o) => {
      calls.push([c, ...a].join(" "));
      if (c !== "powershell.exe") return exec(c, a, o);
      return Promise.resolve({ code: 0, out: `node "${join(root, "dist", "server.js")}" --port ${port}`, err: "", timedOut: false });
    } };
    expect(await run("update", "--apply")).toBe(0);
    expect(calls).toContain("cmd.exe /d /c pnpm build");
    rmSync(join(root, ".git"), { recursive: true });
    expect(await run("update")).toBe(2);
    await run("status");
    expect(says()).toContain("not a git clone");
  });

  it("takes signed versions only once it holds one (signed.test.ts has the rule)", async () => {
    // OpenSSH's answer is played: no key is made by a test.
    options = { ...options, exec: (c, a, o) => (a.includes("verify-tag") ? Promise.resolve({ code: 0, out: "", err: 'Good "git" signature for owner with ED25519 key SHA256:x', timedOut: false }) : exec(c, a, o)) };
    const dev = join(work, "dev");
    writeFileSync(join(dev, "allowed_signers"), 'owner namespaces="git" ssh-ed25519 K\n');
    const good = publish(server("two"));
    git(dev, "tag", "-a", "--cleanup=verbatim", "-m", "x\n-----BEGIN SSH SIGNATURE-----\nK\n-----END SSH SIGNATURE-----", "signed/1");
    git(dev, "push", "-q", "origin", "refs/tags/signed/1");
    publish(server("three"));
    expect(await run("update", "--apply")).toBe(0);
    expect(git(root, "rev-parse", "HEAD")).toBe(good);
    expect(says()).toMatch(/signed by owner \(signed\/1\)[\s\S]*1 published commit\(s\) not taken/);
    expect(await run("update", "--apply")).toBe(0);
    expect(git(root, "rev-parse", "HEAD")).toBe(good);
    expect(says()).toContain("nothing to take");
  });
});

describe("link and unlink", () => {
  const hub = () => join(work, "hub");

  it("goes to the hub and back with the same data", async () => {
    await run("open", "--no-window");
    write("tomatoes");
    expect(await run("link", "--hub", hub())).toBe(0);
    expect(hubConfig).toEqual({});
    expect(await run("link", "--hub", hub(), "--machine", "BOX", "--apply")).toBe(0);
    expect(await up()).toBe(false);
    expect(hubConfig["apps.garden.root"]).toBe(root);
    expect(hubConfig["apps.garden.own_update"]).toContain("update --apply");
    expect(readLink(root)).toEqual({ hub: hub(), machine: "BOX" });
    expect(hubCalls.at(-1)).toContain("-Machine BOX");
    expect(await run("open")).toBe(0);
    expect(hubCalls.at(-1)).toBe("launch garden -Machine BOX");
    await run("status");
    expect(says()).toContain("linked to the hub");
    expect(await run("link", "--apply")).toBe(0); // again: nothing more in the hub
    expect(await run("unlink")).toBe(0);
    expect(readLink(root)).not.toBeNull();
    expect(await run("unlink", "--apply")).toBe(0);
    expect(hubConfig).toEqual({});
    expect(readLink(root)).toBeNull();
    expect(notes()).toEqual(["tomatoes"]);
    await run("unlink");
    expect(says()).toContain("not linked to a hub");
  });

  it("keeps the hub's common folder while linked, and the person's own choice over it, linked or not", async () => {
    const theirs = join(work, "common"), mine = join(work, "mine");
    for (const d of [theirs, mine]) mkdirSync(d);
    const common = async (...args: string[]) => { lines.length = 0; expect(await run("common", ...args)).toBe(0); return says(); };
    expect(await common()).toContain("collects by itself");
    expect(dataRoot({}, root)).toBeNull();

    hubConfig["data.root"] = theirs;
    await run("link", "--hub", hub(), "--apply");
    expect(dataRoot({}, root)).toBe(theirs); // the hub could not open it: still there
    expect(dataRoot({ HUB_DATA: mine }, root)).toBe(mine); // what the hub says at a launch is newer
    expect(await common()).toContain("the hub's");

    expect(await common(mine)).toContain("--apply does it");
    expect(dataRoot({}, root)).toBe(theirs);
    expect(await common(mine, "--apply")).toContain("your choice");
    expect(dataRoot({ HUB_DATA: theirs }, root)).toBe(mine);
    expect(readLink(root)).toEqual({ hub: hub() });
    lines.length = 0;
    await run("status");
    expect(says()).toContain(`common folder: ${mine}`);
    await run("unlink", "--apply");
    expect(readLink(root)).toBeNull();
    expect(dataRoot({}, root)).toBe(mine);

    await common("none", "--apply");
    expect(dataRoot({ HUB_DATA: theirs }, root)).toBeNull();
    await common("hub", "--apply");
    expect(dataRoot({}, root)).toBeNull();
    expect(existsSync(join(root, "data", "alone.json"))).toBe(false);
    for (const wrong of ["mine", join(work, "nowhere"), join(root, "kit.json")]) expect(await run("common", wrong, "--apply")).toBe(2);
  });

  it("asks the hub to stop what the hub started, and opens it by the hub again after an update", async () => {
    await run("link", "--hub", hub(), "--apply");
    const alone = createServer((_q, r) => r.end('{"ok":true,"app":"garden"}'));
    await new Promise<void>((ok) => alone.listen(port, "127.0.0.1", () => ok()));
    const inner = options.exec as Exec;
    options.exec = async (c, a, o) => {
      if (a.includes("stop")) { alone.closeAllConnections(); alone.close(); }
      return inner(c, a, o);
    };
    publish(server("two"));
    expect(await run("update", "--apply")).toBe(0);
    expect(hubCalls.slice(-2)).toEqual(["stop garden -Apply", "launch garden -Mode server"]);
  });

  it("reads the hub's answer after its warnings, and says what a new hub lacks", async () => {
    const inner = options.exec as Exec;
    let warning = "\u001b[33;1mWARNING: apps/other.json: a key nobody knows {x}\u001b[0m\n";
    options.exec = async (c, a, o) => {
      const r = await inner(c, a, o);
      return a.includes("-Json") ? { ...r, out: warning + r.out } : r;
    };
    expect(await run("link", "--hub", hub())).toBe(0);
    warning = "\u001b[33;1mWARNING: no machines\\BOX.json: the apps run with their manifest's defaults\u001b[0m\r\n";
    for (const apply of [[], ["--apply"]]) {
      expect(await run("link", "--hub", hub(), ...apply)).toBe(2);
      expect(says()).toContain("Write machines/BOX.json there");
    }
    expect(hubConfig).toEqual({});
    expect(readLink(root)).toBeNull();
    warning = "";
    await run("link", "--hub", hub(), "--apply");
    delete hubConfig["apps.garden.root"];
    warning = "WARNING: no machines\\BOX.json: gone\n";
    expect(await run("unlink", "--apply")).toBe(0);
  });

  it("refuses a hub that opens the app from another folder", async () => {
    hubConfig["apps.garden.root"] = "~/elsewhere";
    expect(await run("link", "--hub", hub(), "--apply")).toBe(2);
    expect(says()).toContain(`${homedir()}/elsewhere`);
    expect(hubConfig).toEqual({ "apps.garden.root": "~/elsewhere" });
    linkFolder(root, join(work, "same"));
    hubConfig["apps.garden.root"] = join(work, "same");
    expect(await run("link", "--hub", hub())).toBe(0);
    expect(says()).toContain("already in the hub");
  });

  it("refuses a hub that is not one, does not know the app or takes half of it", async () => {
    expect(await run("link")).toBe(2);
    expect(await run("link", "--hub", work)).toBe(2);
    hubBroken = "-Json";
    expect(await run("link", "--hub", hub())).toBe(2);
    hubBroken = "own_update";
    expect(await run("link", "--hub", hub(), "--apply")).toBe(1);
    expect(hubConfig).toEqual({});
    expect(readLink(root)).toBeNull();
    options.exec = async () => ({ code: 0, out: "?", err: "", timedOut: false });
    expect(await run("link", "--hub", hub())).toBe(1);
  });

  it("opens alone when the hub fails or is gone, and unlinks all the same", async () => {
    options.platform = "win32";
    await run("link", "--hub", hub(), "--apply");
    options.platform = HERE;
    hubBroken = "launch";
    expect(await run("open", "--no-window")).toBe(0);
    expect(says()).toContain("opened alone");
    expect((await health()).version).toBe("one");
    rmSync(hub(), { recursive: true });
    expect(await run("open", "--no-window")).toBe(0);
    expect(says()).toContain("no hub.ps1 in");
    await run("status");
    expect(says()).toContain("which is not there");
    expect(await run("unlink", "--apply")).toBe(0);
    expect(says()).toContain("the hub no longer had this folder");
  });
});

// The data an app keeps outside its folder (Patrimoine's), and the kit it does not commit (Budget's).
describe("the data outside the app's folder", () => {
  const outside = () => join(work, "wealth");
  const put = (rel: string, text: string) => { mkdirSync(join(outside(), rel, ".."), { recursive: true }); writeFileSync(join(outside(), rel), text); };
  const read = (rel: string) => readFileSync(join(outside(), rel), "utf8");
  const declare = (dir: string) => writeFileSync(join(dir, "kit.json"), JSON.stringify({ app: "garden", alone: { port: 8830, folder: { env: "GARDEN_DATA", app_data: "garden" } } }));
  beforeEach(() => { process.env.GARDEN_DATA = outside(); });
  afterEach(() => { delete process.env.GARDEN_DATA; });

  it("is found where the app finds it, copied whole and put back as it was", () => {
    declare(root);
    const cfg = readConfig(root);
    expect(cfg.folder).toBe(outside());
    expect(copyFolder(cfg)).toBeNull();
    put("group.yaml", "invented: 1");
    put("snapshots/2026-01-01.yaml", "a: 1");
    put("snapshots/half.yaml.tmp", "hal");
    const copy = copyFolder(cfg, new Date("2026-01-01T10:00:00Z")) as string;
    expect(readdirSync(join(copy, "snapshots"))).toEqual(["2026-01-01.yaml"]);
    putFolderBack(cfg, copy); // nothing changed: nothing written, no copy made
    expect(folderCopiesOf(cfg)).toHaveLength(1);
    put("group.yaml", "changed");
    put("snapshots/2026-02-01.yaml", "b: 1");
    rmSync(join(outside(), "snapshots", "2026-01-01.yaml"));
    putFolderBack(cfg, copy);
    expect(read("group.yaml")).toBe("invented: 1");
    expect(read("snapshots/2026-01-01.yaml")).toBe("a: 1");
    expect(existsSync(join(outside(), "snapshots", "2026-02-01.yaml"))).toBe(false);
    const kept = folderCopiesOf(cfg); // what the failed version had written is in a copy, not lost
    expect(kept).toHaveLength(2);
    expect(readFileSync(join(cfg.copies, kept[0] as string, "group.yaml"), "utf8")).toBe("changed");
    putFolderBack(cfg, null);
    expect(read("group.yaml")).toBe("invented: 1");
    expect(() => putFolderBack(cfg, `${copy}x`)).toThrow("is gone");
    dailyCopy(cfg, new Date("2026-03-01T10:00:00Z"));
    expect(folderCopiesOf(cfg).every((n) => !n.startsWith("files-2026-01"))).toBe(true);
    expect(dailyCopy(cfg, new Date("2026-03-01T11:00:00Z"))).toBeNull();
    linkFolder(join(work, "nowhere"), join(outside(), "gone"));
    expect(() => copyFolder(cfg)).toThrow("could not be copied");
    expect(readdirSync(cfg.copies).filter((n) => n.endsWith(".part"))).toEqual([]);
  });

  // Windows has no such modes: the folder there has the rights of the one it is in.
  it.skipIf(process.platform === "win32")("is closed to others with data/, by the server or a command, and still read by its owner", async () => {
    const mode = (path: string) => statSync(path).mode & 0o777;
    const said: string[] = [];
    declare(root);
    put("group.yaml", "invented: 1");
    chmodSync(outside(), 0o755);
    privateData(root, (l) => said.push(l));
    expect([mode(join(root, "data")), mode(outside()), read("group.yaml")]).toEqual([0o700, 0o700, "invented: 1"]);
    for (const dir of [join(root, "data"), outside()]) chmodSync(dir, 0o755);
    expect(await run("copy")).toBe(0);
    expect([mode(join(root, "data")), mode(outside())]).toEqual([0o700, 0o700]);
    expect(said).toEqual([]);
    // No "alone" in kit.json: data/ all the same.
    writeFileSync(join(root, "kit.json"), JSON.stringify({ app: "garden" }));
    chmodSync(join(root, "data"), 0o755);
    privateData(root);
    expect(mode(join(root, "data"))).toBe(0o700);
  });

  it.skipIf(process.platform === "win32")("leaves a folder that is not the app's own, and says it", async () => {
    const home = join(work, "home");
    mkdirSync(join(home, "me"), { recursive: true });
    chmodSync(home, 0o755);
    expect(closeFolder(home, join(home, "me"))).toContain("not the app's own");
    expect(closeFolder(home, home)).toContain("not the app's own");
    expect(statSync(home).mode & 0o777).toBe(0o755);
    expect(closeFolder(join(work, "nowhere"))).toBeNull();
    declare(root);
    mkdirSync(outside());
    chmodSync(outside(), 0o1777);
    expect(await run("status")).toBe(0);
    expect(says()).toContain("may be readable by others");
    expect(statSync(outside()).mode & 0o1777).toBe(0o1777);
  });

  it("defaults to the brain's app-data, and must say both names", () => {
    declare(root);
    delete process.env.GARDEN_DATA;
    const home = process.env.BRAIN_HOME;
    process.env.BRAIN_HOME = join(work, "brain");
    try { expect(readConfig(root).folder).toBe(join(work, "brain", "app-data", "garden")); }
    finally { if (home === undefined) delete process.env.BRAIN_HOME; else process.env.BRAIN_HOME = home; }
    writeFileSync(join(root, "kit.json"), JSON.stringify({ app: "garden", alone: { port: 1, folder: { env: "X", app_data: "../up" } } }));
    expect(() => readConfig(root)).toThrow("app_data");
  });

  it("comes back with the former version when an update fails", async () => {
    declare(join(work, "dev"));
    publish(server("one"));
    await run("update", "--apply");
    put("group.yaml", "invented: 1");
    await run("open", "--no-window");
    await run("status");
    expect(says()).toContain(`its data in ${outside()}`);
    await run("copy");
    expect(says()).toMatch(/app-.* and .*files-/);
    publish(server("two", `(await import("node:fs")).writeFileSync(${JSON.stringify(join(outside(), "group.yaml"))}, "broken"); process.exit(1);`));
    expect(await run("update", "--apply")).toBe(1);
    expect(read("group.yaml")).toBe("invented: 1");
    expect((await health()).version).toBe("one");
  });
});

describe("a kit laid and never committed", () => {
  const KIT = ["/ui/", "/tools/", "/vendor/", "/package.json", "/pnpm-lock.yaml", "/push.json", "/install.ps1"];
  let kit: string, first: string;
  const file = (base: string, rel: string, text: string) => { mkdirSync(join(base, rel, ".."), { recursive: true }); writeFileSync(join(base, rel), text); };
  const commitAll = (dir: string) => { git(dir, "add", "-A", "-f"); git(dir, "commit", "-qm", "x"); return git(dir, "rev-parse", "HEAD"); };
  const has = (rel: string) => existsSync(join(root, rel));
  const text = (rel: string) => readFileSync(join(root, rel), "utf8");
  const declare = (commit: string | undefined, more: object = {}) => writeFileSync(join(work, "dev", "kit.json"), JSON.stringify({ app: "garden", files: "installed", template: "web", kit_commit: commit, declined: ["bus/"], alone: { port: 8830, name: "Jardin" }, ...more }));
  const pin = (commit: string | undefined, more: object = {}, code = server("one")) => { declare(commit, more); return publish(code); };
  const setup = async () => {
    git(root, "pull", "-q", "--ff-only");
    const commit = (JSON.parse(text("kit.json")) as { kit_commit?: string }).kit_commit;
    if (commit) await fetchKit(root, kit, commit);
    return runSetup(root, kit, { exec, platform: "win32", say: (l) => lines.push(l), port });
  };

  beforeEach(() => {
    kit = join(work, "kitsource");
    git(work, "init", "-q", "-b", "main", kit);
    file(kit, "kit/VERSION", "1.0.0\n");
    file(kit, "kit/template/ui/base.css", "/* {name} {id} {port} {kit_version} */");
    file(kit, "kit/template/ui/old.css", "old");
    file(kit, "kit/template/ui/vendor/lib.js", "var a='{id}'");
    file(kit, "kit/template/bus/bus.js", "declined");
    file(kit, "kit/template/kit.json", "{}");
    file(kit, "kit/template/package.json", "base");
    file(kit, "kit/template-web/package.json", '{ "type": "module" }');
    file(kit, "kit/template-web/push.json", '{ "publicKey": "" }');
    file(kit, "kit/template-web/src/server.js", "the kit's own server");
    file(kit, "kit/web/package.json", '{ "name": "@hub/web-kit", "version": "0.1.0", "files": ["README.md", "src"] }');
    file(kit, "kit/web/README.md", "read\r\nme");
    file(kit, "kit/web/src/a.ts", "a");
    first = commitAll(kit);
    const dev = join(work, "dev");
    git(dev, "rm", "-q", "--cached", "package.json", "pnpm-lock.yaml");
    rmSync(join(dev, "package.json"));
    rmSync(join(dev, "pnpm-lock.yaml"));
    writeFileSync(join(dev, ".gitignore"), ["data/", "dist/", "node_modules/", ...KIT].join("\n") + "\n");
    pin(first);
  });

  it("is laid from its commit, the app's own files kept, and git sees none of it", async () => {
    const calls: string[] = [];
    const inner = options.exec as Exec;
    git(root, "pull", "-q", "--ff-only");
    await fetchKit(root, kit, first);
    expect(await runSetup(root, kit, { say: (l) => lines.push(l), port, platform: "win32", exec: async (c, a, o) => { calls.push([c, ...a].join(" ")); return inner(c, a, o); } })).toBe(0);
    expect(calls.at(-1)).toMatch(/^powershell\.exe .*install\.ps1 -Alone -Apply$/);
    expect(text("ui/base.css")).toBe("/* Jardin garden 8830 1.0.0 */");
    expect(text("ui/vendor/lib.js")).toBe("var a='{id}'");
    expect(text("package.json")).toBe('{ "type": "module" }');
    expect(has("bus/bus.js")).toBe(false);
    expect(text("src/server.js")).toContain("createServer");
    expect(statSync(join(root, "vendor", "hub-web-kit", "src", "a.ts")).mode & 0o222).toBe(0);
    expect(JSON.parse(text("vendor/hub-web-kit/hub-web-kit.stamp.json"))).toMatchObject({ version: "0.1.0", kit_version: "1.0.0" });
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(readKit(root)).toMatchObject({ source: kit, commit: first });
    expect(await layKit(readConfig(root), first)).toBe(0);
  });

  it("refuses to lay a file git would offer to commit, and a kit it cannot name", async () => {
    writeFileSync(join(work, "dev", ".gitignore"), "data/\ndist/\nnode_modules/\n/ui/\n/vendor/\n");
    pin(first);
    expect(await setup()).toBe(2);
    expect(says()).toMatch(/nothing was laid: .*package\.json/);
    expect(has("ui")).toBe(false);
    pin(undefined);
    expect(await setup()).toBe(2);
    expect(says()).toContain("names no kit_commit");
    const bad = (more: object) => { writeFileSync(join(root, "kit.json"), JSON.stringify({ app: "garden", files: "installed", alone: { port: 1 }, ...more })); return () => readConfig(root); };
    expect(bad({ kit_commit: "main" })).toThrow("whole commit id");
    expect(bad({ template: "../up" })).toThrow("template");
    git(root, "checkout", "-q", "kit.json");
    await expect(layKit({ ...readConfig(root), kit: { commit: first, template: "web", declined: [] } }, first)).rejects.toThrow("no kit was laid");
    await expect(fetchKit(root, join(work, "nowhere"), "0".repeat(40))).rejects.toThrow("git fetch failed");
  });

  it("moves with the app's version: new, changed and dropped files, one changed here set aside, this copy's key kept", async () => {
    await setup();
    await exec("pnpm", ["build"], {});
    file(root, "push.json", '{ "publicKey": "mine" }');
    writeFileSync(join(root, "ui", "base.css"), "edited here");
    file(root, "pnpm-lock.yaml", "made here");
    file(kit, "kit/VERSION", "1.1.0\n");
    rmSync(join(kit, "kit/template/ui/old.css"));
    file(kit, "kit/template/ui/new.css", "new");
    file(kit, "kit/template-web/push.json", '{ "publicKey": "", "more": 1 }');
    file(kit, "kit/web/src/b.ts", "b");
    rmSync(join(kit, "kit/web/src/a.ts"));
    const second = commitAll(kit);
    // The app also takes a file of the kit's as its own: git would refuse to write over the laid one.
    file(join(work, "dev"), "tools/own.mjs", "own");
    file(join(work, "dev"), "ui/vendor/lib.js", "the app's");
    git(join(work, "dev"), "add", "-f", "ui/vendor/lib.js", "tools/own.mjs");
    pin(second);
    expect(await run("update")).toBe(0);
    expect(says()).toContain(`the kit at ${second.slice(0, 7)}`);
    expect(text("ui/base.css")).toBe("edited here"); // a plan writes nothing
    expect(await run("update", "--apply")).toBe(0);
    expect(text("ui/base.css")).toBe("/* Jardin garden 8830 1.1.0 */");
    expect(text("ui/vendor/lib.js")).toBe("the app's");
    expect([has("ui/old.css"), has("ui/new.css"), has("vendor/hub-web-kit/src/a.ts"), has("vendor/hub-web-kit/src/b.ts")]).toEqual([false, true, false, true]);
    expect(text("push.json")).toContain("mine");
    const [aside] = readdirSync(join(root, "data", "kit-replaced"));
    expect(text(`data/kit-replaced/${aside}/ui/base.css`)).toBe("edited here");
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(has("data/pnpm-lock.before")).toBe(false);
    await run("update");
    expect(says()).toContain("already up to date");
  });

  it("goes back with the app when the new version fails", async () => {
    await setup();
    await exec("pnpm", ["build"], {});
    file(root, "pnpm-lock.yaml", "made here");
    write("tomatoes");
    file(kit, "kit/template/ui/new.css", "new");
    file(kit, "kit/template/ui/base.css", "two");
    pin(commitAll(kit), {}, server("two", "process.exit(1);"));
    const inner = options.exec as Exec;
    options.exec = async (c, a, o) => { if ((c === "pnpm" || c === "cmd.exe") && a.includes("install") && text("ui/base.css") === "two") writeFileSync(join(root, "pnpm-lock.yaml"), "moved"); return inner(c, a, o); };
    expect(await run("update", "--apply")).toBe(1);
    expect(says()).toContain("the former version and its data are back");
    expect(text("ui/base.css")).toBe("/* Jardin garden 8830 1.0.0 */");
    expect(has("ui/new.css")).toBe(false);
    expect(text("pnpm-lock.yaml")).toBe("made here");
    expect(readKit(root)?.commit).toBe(first);
    expect(notes()).toEqual(["tomatoes"]);
  });

  it("takes over a folder the hub laid, and refuses to update one it did not lay", async () => {
    git(root, "pull", "-q", "--ff-only");
    file(root, "ui/base.css", "laid by the hub, older");
    pin(first, { declined: [] });
    expect(await run("update")).toBe(2);
    expect(says()).toContain("node setup.mjs --kit");
    pin(first);
    expect(await setup()).toBe(0);
    expect(text("ui/base.css")).toContain("1.0.0");
    expect(readdirSync(join(root, "data", "kit-replaced"))).toHaveLength(1);
    pin(undefined);
    expect(await run("update")).toBe(2);
    expect(says()).toContain("names no kit_commit");
  });

  it("installs without PowerShell, refuses while the app answers, and says what failed", async () => {
    git(root, "pull", "-q", "--ff-only");
    await fetchKit(root, kit, first);
    const noShell = (icons: number): Exec => async (c, a, o) => (c === "pwsh" ? { code: -1, out: "", err: "ENOENT", timedOut: false } : a[0]?.endsWith("make-icons.mjs") ? { code: icons, out: "", err: "no icon", timedOut: false } : exec(c, a, o));
    const go = (e: Exec) => runSetup(root, kit, { exec: e, platform: "linux", say: (l) => lines.push(l), port });
    expect(await go(noShell(1))).toBe(1);
    expect(says()).toContain("make-icons failed: no icon");
    expect(await go(noShell(0))).toBe(0);
    expect(has("dist/server.js") && has("data/bucket/inbox")).toBe(true);
    expect(await go(async (c, a, o) => (c === "pwsh" && a.includes("-File") ? { code: 1, out: "", err: "no node", timedOut: false } : exec(c, a, o)))).toBe(1);
    expect(says()).toContain("install.ps1 failed: no node");
    await run("open", "--no-window");
    expect(await go(noShell(0))).toBe(2);
    expect(says()).toContain("stop it first");
  });
});

describe("an app's own Python", () => {
  it("is made once, and again when pyproject.toml changes", async () => {
    writeFileSync(join(root, "kit.json"), JSON.stringify({ app: "garden", alone: { port: 1, python: true } }));
    writeFileSync(join(root, "pyproject.toml"), "one");
    const calls: string[] = [];
    let code = 0;
    const play: Exec = async (c, a) => {
      calls.push([c, ...a].join(" "));
      if (a.includes("venv")) { mkdirSync(join(root, ".venv", "bin"), { recursive: true }); writeFileSync(join(root, ".venv", "bin", "python"), ""); }
      return { code, out: "", err: "no network", timedOut: false };
    };
    const cfg = readConfig(root);
    await ensurePython(cfg, play, "linux");
    await ensurePython(cfg, play, "linux");
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBe("python3 -m venv .venv");
    await ensurePython({ ...cfg, python: ["live"] }, play, "linux"); // another extra: installed again
    expect(calls.pop()).toMatch(/ -e \.\[live\]$/);
    await ensurePython(cfg, play, "linux");
    calls.pop();
    writeFileSync(join(root, "kit.json"), JSON.stringify({ app: "garden", alone: { port: 1, python: ["; x"] } }));
    expect(() => readConfig(root)).toThrow("extras");
    writeFileSync(join(root, "pyproject.toml"), "two");
    code = 1;
    await expect(ensurePython(cfg, play, "linux")).rejects.toThrow("no network");
    code = 0;
    await ensurePython(cfg, play, "linux");
    expect(calls.slice(2).every((c) => c.includes("pip install"))).toBe(true);
    await ensurePython({ ...cfg, python: null }, play, "win32");
    await ensurePython(cfg, async (c) => { calls.push(c); return { code: 1, out: "", err: "x", timedOut: false }; }, "win32").catch(() => {});
    expect(calls.at(-1)).toBe("python");
  });
});

describe("access: who can reach the app, from this computer", () => {
  const AT = "https://pc.example.ts.net";
  const keyIn = (text: string) => /#key=([\w-]+)/.exec(text)?.[1];
  const store = async <T,>(work: (s: ReturnType<typeof openingStore>) => Promise<T>) => {
    const db = openSqlite(join(root, "data", "app.db"));
    try { return await work(openingStore(sqliteDb(db))); } finally { db.close(); }
  };
  const ready = () => { write("tomatoes"); const db = openSqlite(join(root, "data", "app.db")); db.exec(ACCOUNTS_MIGRATION + OPENING_MIGRATION); db.close(); };

  it("opens and closes in the store, after a plan; its key is the owner's", async () => {
    ready();
    expect(await run("access")).toBe(0);
    expect(says()).toContain("opened to this computer alone");
    expect(await run("access", "key")).toBe(2);
    expect(await run("access", "me", "--apply")).toBe(0);
    expect(await run("access", "private", "--at", AT)).toBe(2);
    expect(says()).toContain("needs your name");
    expect(await run("access", "private", "--at", AT, "--name", "Alice")).toBe(0);
    expect(says()).toContain("would open (private)");
    expect(await store((s) => s.read())).toEqual({ level: "me", origin: null });
    lines.length = 0;
    expect(await run("access", "private", "--at", AT, "--name", "Alice", "--apply")).toBe(0);
    expect(await store((s) => s.useKey(keyIn(says())))).toBe("local");
    await store((s) => s.invite("Bo"));
    await run("status");
    expect(says()).toContain(`opened (private) at ${AT}, to you and 1 other`);
    lines.length = 0;
    await run("access");
    expect(says()).toMatch(/Alice \(you\), no passkey yet[\s\S]*Bo, no passkey yet/);
    lines.length = 0;
    expect(await run("access", "key")).toBe(0);
    expect(await store((s) => s.useKey(keyIn(says())))).toBe("local");
    expect(await run("access", "me")).toBe(0);
    expect((await store((s) => s.read())).level).toBe("private");
    expect(await run("access", "me", "--apply")).toBe(0);
    expect((await store((s) => s.read())).level).toBe("me");
    expect(notes()).toEqual(["tomatoes"]);
  });

  it("never opens further than kit.json says, whatever the command, and reads a store that says so as closed", async () => {
    ready();
    await run("access", "internet", "--at", AT, "--name", "Alice", "--apply");
    const file = join(root, "kit.json"), kit = JSON.parse(readFileSync(file, "utf8"));
    const say = (open_at_most: unknown) => writeFileSync(file, JSON.stringify({ ...kit, open_at_most }));
    say("private");
    lines.length = 0;
    expect(await run("access")).toBe(0);
    expect(says()).toContain("opened to this computer alone");
    for (const ask of [["access", "internet", "--at", AT], ["access", "internet", "--at", AT, "--apply"], ["place", "cloudflare", "--at", AT], ["place", "server", "--at", AT]]) {
      lines.length = 0;
      expect(await run(...ask)).toBe(2);
      expect(says()).toContain("never opened to the internet");
    }
    expect(await run("access", "private", "--at", AT, "--apply")).toBe(0);
    say("me");
    expect(await run("access", "private", "--at", AT)).toBe(2);
    say("friends");
    expect(await run("access")).toBe(2);
    expect(says()).toContain("open_at_most must be one of");
  });

  it("refuses an app without the setting, and a word it does not know", async () => {
    expect(await run("access")).toBe(2);
    write("x");
    expect(await run("access", "me", "--apply")).toBe(2);
    expect(says()).toContain("no access setting");
    ready();
    expect(await run("access", "friends")).toBe(2);
    expect(says()).toContain("unknown access: friends");
  });

  it("opens the window with a key while the app asks for a sign-in, by the hub too", async () => {
    ready();
    await run("access", "internet", "--at", AT, "--name", "Alice", "--apply");
    expect(await run("open")).toBe(0);
    expect(shown[0]).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/#key=`));
    expect(await store((s) => s.useKey(keyIn(shown[0]!)))).toBe("local");
    await run("link", "--hub", join(work, "hub"), "--apply");
    expect(await run("open")).toBe(0);
    expect(hubCalls.at(-1)).toBe("launch garden -Mode server");
    expect(await store((s) => s.useKey(keyIn(shown[1]!)))).toBe("local");
    expect(await run("open", "--no-window")).toBe(0);
    expect(shown).toHaveLength(2);
  });

  describe("phone: by Tailscale", () => {
    // Tailscale as its command line answers (1.106), its private network alone.
    let ts: { state: string; suffix: string; certs: string[] | null; ip: string; serve: Record<string, unknown>; asked: string[]; there: boolean; stuck: boolean; peers: Record<string, unknown>; answers: string[] };
    const PHONE = { OS: "iOS", UserID: 7, TailscaleIPs: ["100.64.0.9"] };
    const NAME = "pc.tail1234.ts.net";
    const mine = () => ({ TCP: { [port]: { HTTPS: true } }, Web: { [`${NAME}:${port}`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } } });
    const byDoor = () => ({ TCP: { [port]: { TCPForward: `127.0.0.1:${doorPort(port)}`, ProxyProtocol: 1 } } });
    const asked = (word: string) => ts.asked.filter((a) => a.startsWith(word) && !a.endsWith("--json"));
    beforeEach(() => {
      ts = { state: "Running", suffix: "tail1234.ts.net", certs: [NAME], ip: "100.64.0.1", serve: {}, asked: [], there: true, stuck: false, peers: { a: PHONE }, answers: ["100.64.0.9"] };
      options.exec = async (command, args, o) => {
        if (!/tailscale/i.test(command)) return exec(command, args, o);
        const said = (code: number, out = "", err = "") => ({ code, out, err, timedOut: false });
        if (!ts.there || command !== "tailscale") return said(-1, "", "ENOENT");
        const line = args.join(" ");
        ts.asked.push(line);
        if (line === "status --json") return said(0, JSON.stringify({ BackendState: ts.state, MagicDNSSuffix: ts.suffix, CertDomains: ts.certs, Self: { UserID: 7, TailscaleIPs: [ts.ip] }, Peer: ts.peers }));
        if (line === "serve status --json") return said(0, JSON.stringify(ts.serve));
        if (args[0] === "ping") return said(args[1] === "--tsmp" && ts.answers.includes(args.at(-1)!) ? 0 : 1);
        if (ts.stuck) return said(1, "", "error: not now");
        if (line === `serve --bg --yes --https=${port} http://127.0.0.1:${port}`) ts.serve = mine();
        else if (line === `serve --bg --yes --tcp=${port} --proxy-protocol=1 tcp://127.0.0.1:${doorPort(port)}`) ts.serve = byDoor();
        else if (line === `serve --${JSON.stringify(ts.serve).includes("TCPForward") ? "tcp" : "https"}=${port} off`) ts.serve = {};
        else return said(1, "", `unexpected: ${line}`);
        return said(0);
      };
      ready();
    });

    it("plans, then carries the address and opens, with a code for the camera; closing takes it back", async () => {
      expect(await run("access", "phone")).toBe(2);
      expect(says()).toContain("needs your name");
      expect(await run("access", "phone", "--name", "Alice")).toBe(0);
      expect(says()).toContain(`would open to your own devices at https://${NAME}:${port}`);
      expect(asked("serve")).toEqual([]);
      expect((await store((s) => s.read())).level).toBe("me");

      expect(await run("access", "phone", "--name", "Alice", "--apply")).toBe(0);
      expect(await store((s) => s.read())).toEqual({ level: "private", origin: `https://${NAME}:${port}` });
      expect(ts.serve).toEqual(mine());
      expect(says()).toContain("█");
      expect(says()).toContain("the app is stopped: start it");
      expect(await store((s) => s.useKey(keyIn(says())))).toBe("local");
      lines.length = 0;
      await run("access");
      expect(says()).toContain("to your private network alone");

      // Again: another way in, nothing carried twice.
      lines.length = 0;
      expect(await run("access", "phone", "--apply")).toBe(0);
      expect(asked("serve")).toHaveLength(1);
      expect(await store((s) => s.useKey(keyIn(says())))).toBe("local");

      expect(await run("access", "me", "--apply")).toBe(0);
      expect(ts.serve).toEqual({});
      expect(asked("funnel")).toEqual([]);
    });

    it("draws no code for a phone that does not answer, says what to do there, and draws it once it does", async () => {
      const ask = async () => {
        lines.length = 0;
        expect(await run("access", "phone", "--name", "Alice", "--apply")).toBe(0);
        return says();
      };
      ts.answers = [];
      const silent = await ask();
      expect(silent).not.toContain("█");
      expect(silent).toContain("open Tailscale, turn it off then on");
      expect(await store((s) => s.useKey(keyIn(silent)))).toBe("local"); // the link stays, for another device
      // Somebody else's phone, a shared one or a computer that answers is not the owner's phone.
      ts.peers = { a: { ...PHONE, UserID: 8 }, b: { ...PHONE, ShareeNode: true }, c: { ...PHONE, OS: "linux" }, d: { OS: "android", UserID: 7, TailscaleIPs: null } };
      ts.answers = ["100.64.0.9"];
      const none = await ask();
      expect(none).not.toContain("█");
      expect(none).toContain("has no phone of yours");
      // One phone of two is enough.
      ts.peers = { a: PHONE, b: { OS: "android", UserID: 7, TailscaleIPs: ["100.64.0.10"] } };
      ts.answers = ["100.64.0.10"];
      expect(await ask()).toContain("█");
    });

    it("names the gesture that is missing, and changes nothing", async () => {
      const refused = async (word: string) => {
        lines.length = 0;
        expect(await run("access", "phone", "--name", "Alice", "--apply")).toBe(2);
        expect(says()).toContain(word);
      };
      ts.there = false;
      await refused("https://tailscale.com/download");
      ts.there = true;
      ts.state = "NeedsLogin";
      await refused("not connected here (NeedsLogin)");
      Object.assign(ts, { state: "Running", certs: null });
      await refused("Enable HTTPS");
      ts.suffix = "home.example";
      await refused(`Put in ${certificateFolder()} the certificate of a name that leads to 100.64.0.1`);
      Object.assign(ts, { suffix: "tail1234.ts.net", certs: [NAME] });
      ts.serve = { ...mine(), AllowFunnel: { [`${NAME}:${port}`]: true } };
      await refused("whole internet");
      ts.serve = { Foreground: { a1: { ...mine(), AllowFunnel: { [`${NAME}:${port}`]: true } } } };
      await refused("whole internet");
      // On another port, by its page or by its connections, to the app or to its door.
      const other = { AllowFunnel: { [`${NAME}:443`]: true, [`${NAME}:8443`]: false } };
      for (const to of [`http://127.0.0.1:${port}`, `http://localhost:${port}/`, String(port), `https+insecure://127.0.0.1:${doorPort(port)}`]) {
        ts.serve = { ...mine(), Web: { ...mine().Web, [`${NAME}:443`]: { Handlers: { "/": { Proxy: to } } } }, ...other };
        await refused("whole internet, on port 443");
      }
      ts.serve = { Foreground: { a1: { TCP: { 443: { TCPForward: `127.0.0.1:${doorPort(port)}` } }, ...other } } };
      await refused("whole internet, on port 443");
      expect(says()).toContain("Close it first: stop the « tailscale funnel » a terminal still runs for port 443");
      ts.serve = { TCP: { [port]: { HTTP: true } }, Web: mine().Web };
      await refused("something else on port");
      ts.serve = { TCP: { [port]: { TCPForward: "127.0.0.1:22" } } };
      await refused("something else on port");
      expect(asked("serve")).toEqual([]);
      expect(await store((s) => s.read())).toEqual({ level: "me", origin: null });
    });

    it("stays closed when Tailscale fails, and closes all the same when it keeps the address", async () => {
      ts.stuck = true;
      expect(await run("access", "phone", "--name", "Alice", "--apply")).toBe(1);
      expect(says()).toContain("error: not now");
      expect((await store((s) => s.read())).level).toBe("me");
      ts.stuck = false;
      await run("access", "phone", "--name", "Alice", "--apply");
      ts.stuck = true;
      expect(await run("access", "me", "--apply")).toBe(0);
      expect((await store((s) => s.read())).level).toBe("me");
      expect(says()).toContain(`tailscale serve --https=${port} off`);
    });

    it("takes the address back however the app was closed, and reads the setting with a Tailscale that says nothing", async () => {
      await run("access", "phone", "--name", "Alice", "--apply");
      await store((s) => s.close());
      expect(await run("access", "me")).toBe(0);
      expect(ts.serve).toEqual(mine());
      expect(await run("access", "me", "--apply")).toBe(0);
      expect(ts.serve).toEqual({});
      await run("access", "phone", "--apply");
      await run("access", "internet", "--at", AT, "--apply");
      expect(await run("access", "me", "--apply")).toBe(0);
      expect(ts.serve).toEqual({});
      await run("access", "phone", "--apply");
      // Funnel to something else is not the app's affair.
      ts.serve = { ...mine(), Web: { ...mine().Web, [`${NAME}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" }, "/x": { Proxy: `http://192.0.2.4:${port}` } } } }, AllowFunnel: { [`${NAME}:443`]: true } };
      lines.length = 0;
      await run("access");
      expect(says()).toContain("to your private network alone");
      // Closed with a Funnel still leading here: the app's own entry goes, and the Funnel is said.
      ts.serve = { TCP: { ...mine().TCP, 443: { TCPForward: `127.0.0.1:${port}` } }, Web: mine().Web, AllowFunnel: { [`${NAME}:443`]: true } };
      ts.asked = [];
      expect(await run("access", "me", "--apply")).toBe(0);
      expect(asked("serve")).toEqual([`serve --https=${port} off`]);
      expect(says()).toContain("Close it: tailscale funnel --tcp=443 off");
      ts.serve = { TCP: { ...mine().TCP, 443: { TCPForward: `127.0.0.1:${port}` } }, Web: mine().Web, AllowFunnel: { [`${NAME}:443`]: true, [`${NAME}:${port}`]: true } };
      ts.asked = [];
      await run("access", "me", "--apply");
      expect(asked("serve")).toEqual([]);
      expect(says()).toContain(`Close it: tailscale funnel --tcp=443 off, then tailscale funnel --https=${port} off`);
      ts.serve = {};
      await run("access", "phone", "--apply");
      const real = options.exec!;
      options.exec = (c, a, o) => (c === "tailscale" ? Promise.resolve({ code: 1, out: "failed to connect", err: "", timedOut: false }) : real(c, a, o));
      expect(await run("access")).toBe(0);
      expect(says()).toContain("Tailscale does not say whether it carries");
      expect(await run("access", "me", "--apply")).toBe(0);
      expect(says()).toContain("Tailscale does not say whether it still carries");
    });

    it("says that another address leaves the former passkeys behind", async () => {
      await run("access", "private", "--at", AT, "--name", "Alice", "--apply");
      lines.length = 0;
      await run("access", "phone", "--apply");
      expect(says()).toContain(`the address changes, from ${AT}`);
      expect((await store((s) => s.read())).origin).toBe(`https://${NAME}:${port}`);
    });

    describe("on a network whose own server gives no certificate", () => {
      const OWN = "pc.home.example";
      let leads: Record<string, string[]>;
      beforeEach(() => {
        vi.stubEnv("BRAIN_TLS_DIR", join(work, "tls"));
        Object.assign(ts, { suffix: "home.example", certs: null });
        leads = { [OWN]: ["100.64.0.1"] };
        options.resolve = async (name) => leads[name] ?? [];
      });
      afterEach(() => vi.unstubAllEnvs());

      it("opens by the app's own https door, at the certificate's name; closing takes it back", async () => {
        putCertificate(join(work, "tls"), makeCertificate(["*.home.example", "elsewhere.example", OWN]));
        expect(await run("access", "phone", "--name", "Alice", "--apply")).toBe(0);
        expect(await store((s) => s.read())).toEqual({ level: "private", origin: `https://${OWN}:${port}` });
        expect(ts.serve).toEqual(byDoor());
        expect(says()).toContain("its certificate ends on 20");
        expect(says()).not.toContain("without its https door");
        await run("access");
        expect(says()).toContain("to your private network alone");
        ts.stuck = true;
        await run("access", "me", "--apply");
        expect(says()).toContain(`By hand: tailscale serve --tcp=${port} off`);
        ts.stuck = false;
        await run("access", "phone", "--apply");
        expect(await run("access", "me", "--apply")).toBe(0);
        expect(ts.serve).toEqual({});
      });

      it("goes from one way to the other", async () => {
        putCertificate(join(work, "tls"), makeCertificate([OWN]));
        await run("access", "phone", "--name", "Alice", "--apply");
        ts.certs = [NAME];
        expect(await run("access", "phone", "--apply")).toBe(0);
        expect(ts.serve).toEqual(mine());
        expect((await store((s) => s.read())).origin).toBe(`https://${NAME}:${port}`);
      });

      it("says when the running app has no door yet", async () => {
        putCertificate(join(work, "tls"), makeCertificate([OWN]));
        expect(await run("open", "--no-window")).toBe(0);
        expect(await run("access", "phone", "--name", "Alice", "--apply")).toBe(0);
        expect(says()).toContain("the app runs without its https door");
        const door = createServer().listen(doorPort(port), "127.0.0.1");
        lines.length = 0;
        expect(await run("access", "phone", "--apply")).toBe(0);
        expect(says()).not.toContain("without its https door");
        await new Promise((ok) => door.close(ok));
        await run("stop");
      });

      it("refuses a certificate that ended or whose name leads elsewhere, and a plain port given to the network", async () => {
        const refused = async (word: string) => {
          lines.length = 0;
          expect(await run("access", "phone", "--name", "Alice", "--apply")).toBe(2);
          expect(says()).toContain(word);
        };
        putCertificate(join(work, "tls"), makeCertificate([OWN], -1));
        await refused("ended on 20");
        putCertificate(join(work, "tls"), makeCertificate([OWN]));
        for (const to of [[], ["203.0.113.4"], ["100.64.0.1", "203.0.113.4"]]) {
          leads[OWN] = to;
          await refused("does not lead to this computer's private address (100.64.0.1)");
        }
        putCertificate(join(work, "tls"), makeCertificate(["*.home.example"]));
        await refused("is for no whole name");
        leads[OWN] = ["100.64.0.1"];
        putCertificate(join(work, "tls"), makeCertificate([OWN]));
        for (const to of [{ TCPForward: `127.0.0.1:${port}` }, { TCPForward: `127.0.0.1:${doorPort(port)}` }]) {
          ts.serve = { TCP: { [port]: to } };
          await refused("something else on port");
        }
        ts.serve = { ...byDoor(), AllowFunnel: { [`${OWN}:${port}`]: true } };
        await refused("whole internet");
        expect(asked("serve")).toEqual([]);
        expect((await store((s) => s.read())).level).toBe("me");
      });

      it("asks the system where a name leads, when nobody says it", async () => {
        putCertificate(join(work, "tls"), makeCertificate(["nowhere.invalid"]));
        delete options.resolve;
        expect(await run("access", "phone", "--name", "Alice")).toBe(2);
        expect(says()).toContain("nowhere.invalid, which does not lead to this computer");
      });
    });

    it("finds the command in the installer's folder when the terminal does not know it", async () => {
      const real = options.exec!;
      const seen: string[] = [];
      options.exec = (command, args, o) => {
        if (command === "tailscale") return Promise.resolve({ code: -1, out: "", err: "ENOENT", timedOut: false });
        if (command.endsWith("tailscale.exe")) { seen.push(command); return real("tailscale", args, o); }
        return exec(command, args, o);
      };
      options.platform = "win32";
      expect(await run("access", "phone", "--name", "Alice")).toBe(0);
      expect(seen[0]).toBe("C:\\Program Files\\Tailscale\\tailscale.exe");
    });
  });

  it("the data's own user id is kit.json's", () => {
    const kit = JSON.parse(readFileSync(join(root, "kit.json"), "utf8")) as { alone: Record<string, unknown> };
    expect(readConfig(root).localUser).toBe("local");
    writeFileSync(join(root, "kit.json"), JSON.stringify({ ...kit, alone: { ...kit.alone, user: "alice" } }));
    expect(readConfig(root).localUser).toBe("alice");
  });
});
