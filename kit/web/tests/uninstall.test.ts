// An app taken off (../src/alone/uninstall.ts), over a real folder, a real git clone and a real SQLite file. Windows' icons
// and list of apps are played here: the real ones are tried by trial/windows.ps1.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile, type Exec } from "../src/ai/node.ts";
import { readConfig } from "../src/alone/config.ts";
import { copiesOf, copyStore, dailyCopy, PROOF_DAYS, proveCopy, readMarks } from "../src/alone/copies.ts";
import { runAlone } from "../src/alone/index.ts";
import { entryKey, filesBeside, keptData } from "../src/alone/uninstall.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 }); // real git clones, a real server
let work: string, root: string, lines: string[], calls: string[][], listed: Map<string, string>, served: string | null, brain: string | undefined, home: string;
const cfg = () => readConfig(root);
const says = () => lines.join("\n");
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...a], { cwd, encoding: "utf8" });
const write = (text: string, file = cfg().store) => { const db = new DatabaseSync(file); db.exec("CREATE TABLE IF NOT EXISTS notes (text TEXT)"); db.prepare("INSERT INTO notes VALUES (?)").run(text); db.close(); };
const notes = (file: string) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare("SELECT text FROM notes").all().map((r) => r.text); } finally { db.close(); } };

/** Windows' own programs, played; git is the real one. */
const exec: Exec = async (command, args, o) => {
  const ok = (out = "", code = 0) => ({ code, out, err: "" });
  if (command === "git") return execFile(command, args, o);
  calls.push([command, ...args]);
  if (command === "tailscale" && served !== null) {
    if (args.at(-1) === "off") served = "{}";
    return ok(served);
  }
  if (command === "powershell.exe") return ok(`${join(work, "Desktop")}\r\n${join(work, "Programs")}\r\n`);
  if (command === "reg.exe") {
    if (args[0] === "add") listed.set(args[3]!, `${args[5]}    ${args[7]}`);
    if (args[0] === "delete") listed.clear();
    if (args[0] === "query") return listed.size ? ok([...listed].map(([n, v]) => `    ${n}    ${v}`).join("\r\n")) : ok("", 1);
  }
  return ok();
};
const run = (platform: string, ...argv: string[]) => runAlone(root, argv, { exec, platform, say: (l) => lines.push(l) });
const lnk = (path: string, target: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, Buffer.concat([Buffer.from("L\0\0"), Buffer.from(`--headless "${target}" open`, "utf16le")])); };

beforeEach(() => {
  home = process.cwd();
  brain = process.env.BRAIN_HOME;
  work = mkdtempSync(join(tmpdir(), "uninstall-"));
  process.env.BRAIN_HOME = join(work, "brain");
  [lines, calls, listed, served] = [[], [], new Map(), null];
  const dev = join(work, "dev");
  git(work, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(work, "clone", "-q", "origin.git", "dev");
  git(dev, "checkout", "-qB", "main");
  writeFileSync(join(dev, ".gitignore"), "data/\n");
  writeFileSync(join(dev, "package.json"), '{ "version": "1.2.3" }');
  writeFileSync(join(dev, "kit.json"), JSON.stringify({ app: "garden", alone: { port: 1, store: "data/app.db", name: "Jardin" } }));
  git(dev, "add", "-A");
  git(dev, "commit", "-qm", "A garden");
  git(dev, "push", "-q", "origin", "main");
  root = join(work, "garden");
  git(work, "clone", "-q", "origin.git", "garden");
  mkdirSync(join(root, "data", "photos"), { recursive: true });
  write("tomatoes");
  writeFileSync(join(root, "data", "photos", "été.jpg"), "a picture");
  writeFileSync(join(root, "data", "server.log"), "noise");
});
afterEach(() => {
  process.chdir(home);
  if (brain === undefined) delete process.env.BRAIN_HOME;
  else process.env.BRAIN_HOME = brain;
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("uninstall", () => {
  it("is a plan first, then keeps the data apart and takes the folder off", async () => {
    copyStore(cfg());
    const copies = cfg().copies;
    expect(await run("linux", "uninstall")).toBe(0);
    expect(says()).toMatch(/data is kept: the store and 1 files beside it[\s\S]*a plan only/);
    expect(existsSync(root)).toBe(true);
    expect(await run("linux", "uninstall", "--apply")).toBe(0);
    expect(existsSync(root)).toBe(false);
    expect(readdirSync(work).filter((n) => n.includes("removed"))).toEqual([]);
    const [kept] = keptData("garden");
    expect(notes(join(kept!, "store.db"))).toEqual(["tomatoes"]);
    expect(readFileSync(join(kept!, "data", "photos", "été.jpg"), "utf8")).toBe("a picture");
    expect(readdirSync(join(kept!, "data"))).toEqual(["photos"]);
    expect(existsSync(copies)).toBe(true);
  });

  it("gives the kept data back to the app installed again, and writes over no file", async () => {
    await run("linux", "uninstall", "--apply");
    process.chdir(home);
    const [kept] = keptData("garden");
    git(work, "clone", "-q", "origin.git", "garden");
    // The server the restore starts, to prove the store.
    mkdirSync(join(root, "dist"));
    writeFileSync(join(root, "dist", "server.js"), `require("http").createServer((q, r) => r.end('{"app":"garden"}')).listen(+process.argv.at(-1), "127.0.0.1")`);
    const put = (...a: string[]) => runAlone(root, [...a, "--port", "18733"], { exec: execFile, say: (l) => lines.push(l) });
    await put("status");
    expect(says()).toContain(`restore "${kept}"`);
    expect(await put("restore", kept!)).toBe(0);
    expect(existsSync(cfg().store)).toBe(false);
    expect(await put("restore", kept!, "--apply")).toBe(0);
    expect(notes(cfg().store)).toEqual(["tomatoes"]);
    expect(readFileSync(join(root, "data", "photos", "été.jpg"), "utf8")).toBe("a picture");
    writeFileSync(join(root, "data", "photos", "été.jpg"), "a newer one");
    await put("restore", kept!, "--apply");
    expect(readFileSync(join(root, "data", "photos", "été.jpg"), "utf8")).toBe("a newer one");
    const other = JSON.parse(readFileSync(join(kept!, "kept.json"), "utf8")) as object;
    writeFileSync(join(kept!, "kept.json"), JSON.stringify({ ...other, app: "kitchen" }));
    expect(await put("restore", kept!, "--apply")).toBe(2);
  });

  it("takes back the address Tailscale carries to the app, and no other", async () => {
    const carries = (to: string) => JSON.stringify({ TCP: { 1: { HTTPS: true } }, Web: { "pc.example.test:1": { Handlers: { "/": { Proxy: to } } } } });
    served = carries("http://127.0.0.1:1");
    expect(await run("linux", "uninstall")).toBe(0);
    expect(says()).toContain("its address on your private network");
    expect(served).not.toBe("{}");
    expect(await run("linux", "uninstall", "--apply")).toBe(0);
    expect(served).toBe("{}");
    expect(says()).toContain("Tailscale no longer carries the address");

    process.chdir(home);
    git(work, "clone", "-q", "origin.git", "garden");
    const other = (served = carries("http://127.0.0.1:2"));
    expect(await run("linux", "uninstall", "--apply")).toBe(0);
    expect(served).toBe(other);
  });

  it("erases the data only when the app is named", async () => {
    copyStore(cfg());
    const copies = cfg().copies;
    for (const said of ["", "yes", "kitchen"]) expect(await run("linux", "uninstall", "--apply", "--erase-data", said)).toBe(2);
    expect(existsSync(cfg().store)).toBe(true);
    expect(await run("linux", "uninstall", "--erase-data", "garden", "--apply")).toBe(0);
    expect(says()).toContain("ITS DATA, for good");
    expect([existsSync(root), existsSync(copies), keptData("garden").length]).toEqual([false, false, 0]);
  });

  it("refuses a folder that holds work, and says which", async () => {
    const refused = async (why: string) => { expect(await run("linux", "uninstall", "--apply")).toBe(2); expect(lines.at(-1)).toContain(why); expect(existsSync(cfg().store)).toBe(true); };
    writeFileSync(join(root, "idea.txt"), "x");
    await refused("idea.txt");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "mine");
    await refused("never sent");
    git(root, "reset", "-q", "--hard", "HEAD~1");
    writeFileSync(join(root, "package.json"), "{}");
    git(root, "stash", "-q");
    await refused("put aside");
    git(root, "stash", "drop", "-q");
    git(root, "worktree", "add", "-q", "--detach", join(work, "other"));
    await refused("worktrees");
  });

  it("does not follow a link out of data/, nor take off what it names", async () => {
    mkdirSync(join(work, "elsewhere"));
    writeFileSync(join(work, "elsewhere", "film.mp4"), "x");
    symlinkSync(join(work, "elsewhere"), join(root, "data", "films"), "junction");
    expect(filesBeside(cfg())).toEqual(["photos/été.jpg"]);
    expect(await run("linux", "uninstall", "--apply")).toBe(0);
    expect(existsSync(join(work, "elsewhere", "film.mp4"))).toBe(true);
  });

  it("keeps everything when the data cannot be kept", async () => {
    writeFileSync(join(work, "brain"), "a file in the way");
    expect(await run("linux", "uninstall", "--apply")).toBe(1);
    expect(existsSync(cfg().store)).toBe(true);
    rmSync(join(work, "brain"));
  });

  it("does not take off an app that lives elsewhere", async () => {
    writeFileSync(join(root, "data", "place.json"), JSON.stringify({ place: "cloudflare", origin: "https://garden.example.org" }));
    expect(await run("linux", "uninstall", "--apply")).toBe(2);
    expect(existsSync(root)).toBe(true);
  });

  it("lists itself in Windows once, and takes off its own icons and line alone", async () => {
    expect(await run("win32", "register")).toBe(2);
    expect(await run("win32", "register", "--apply")).toBe(0);
    expect(listed.get("DisplayName")).toBe("REG_SZ    Jardin");
    expect(listed.get("DisplayVersion")).toBe("REG_SZ    1.2.3");
    expect(listed.get("UninstallString")).toMatch(/uninstall --apply & pause"$/);
    expect(await run("win32", "register")).toBe(0);
    const mine = join(root, "tools", "app.mjs");
    lnk(join(work, "Desktop", "Jardin.lnk"), mine);
    lnk(join(work, "Desktop", "Other.lnk"), join(work, "another", "tools", "app.mjs"));
    lnk(join(work, "Programs", "Jardin", "Jardin.lnk"), mine);
    const key = entryKey(cfg());
    expect(await run("win32", "uninstall", "--apply")).toBe(0);
    expect(readdirSync(join(work, "Desktop"))).toEqual(["Other.lnk"]);
    expect(readdirSync(join(work, "Programs"))).toEqual([]);
    expect(calls).toContainEqual(["reg.exe", "delete", key, "/f"]);
    expect(await runAlone(join(work, "dev"), ["register"], { platform: "linux", say: () => {} })).toBe(0);
  });
});

describe("the copies", () => {
  it("live outside the app's folder, each folder its own, and are proven every 28 days", () => {
    const c = cfg(), day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n));
    expect(c.copies.startsWith(join(work, "brain", "app-copies", "garden"))).toBe(true);
    expect(readConfig(join(work, "dev")).copies).not.toBe(c.copies);
    expect(proveCopy(c)).toBeNull();
    dailyCopy(c, day(0));
    expect(proveCopy(c, day(0))).toBe(copiesOf(c)[0]);
    expect(proveCopy(c, day(PROOF_DAYS - 1))).toBeNull();
    const file = join(c.copies, copiesOf(c)[0]!);
    expect(readMarks(c).sums[copiesOf(c)[0]!]).toBe(createHash("sha256").update(readFileSync(file)).digest("hex"));
    write("a change", file);
    expect(() => proveCopy(c, day(PROOF_DAYS))).toThrow("would not bring the data back");
    expect(readdirSync(c.copies).filter((n) => n.startsWith("proof"))).toEqual([]);
  });

  it("made in the folder before are read, and go by the same rule", async () => {
    const c = cfg();
    mkdirSync(c.olderCopies);
    writeFileSync(join(c.olderCopies, "app-2026-01-01T100000000Z.db"), readFileSync(c.store));
    writeFileSync(join(c.olderCopies, "notes.txt"), "a person's");
    dailyCopy(c, new Date("2026-01-10T10:00:00Z"));
    expect(readdirSync(c.olderCopies)).toHaveLength(2);
    dailyCopy(c, new Date("2026-03-01T10:00:00Z"));
    expect(readdirSync(c.olderCopies)).toEqual(["notes.txt"]);
  });
});
