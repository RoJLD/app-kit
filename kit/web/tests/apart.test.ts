// The data of an app taken as a package (../src/alone/apart.ts), over real folders, real servers and real SQLite files.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apartOf, dataIs, isPackage, moveFolder, putApart, renameWhenFree } from "../src/alone/apart.ts";
import { readConfig } from "../src/alone/config.ts";
import { copiesOf } from "../src/alone/copies.ts";
import { runAlone } from "../src/alone/index.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
let work: string, brain: string | undefined, here: string, port: number, lines: string[];
const says = () => lines.join("\n");
const home = () => apartOf("garden");
const freePort = () => new Promise<number>((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); }); });
const run = (root: string, ...argv: string[]) => runAlone(root, [...argv, "--port", String(port)], { say: (l) => lines.push(l), show: () => {}, alert: () => {} });
const health = async () => (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { version: string; notes: string[] };
const note = (root: string, text: string) => { mkdirSync(join(root, "data"), { recursive: true }); const db = new DatabaseSync(join(root, "data", "app.db")); db.exec("CREATE TABLE IF NOT EXISTS notes (text TEXT)"); db.prepare("INSERT INTO notes VALUES (?)").run(text); db.close(); };

/** A package of the app, extracted in a folder of its own. */
function extract(version: string, name = `garden-${version}`): string {
  const root = join(work, name);
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ version, type: "module" }));
  writeFileSync(join(root, "kit.json"), JSON.stringify({ app: "garden", alone: { port: 1, store: "data/app.db" } }));
  writeFileSync(join(root, "release.json"), JSON.stringify({ app: "garden", version }));
  writeFileSync(join(root, "dist", "server.js"), `
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("data/app.db");
db.exec("CREATE TABLE IF NOT EXISTS notes (text TEXT)");
createServer((q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ app: "garden", version: "${version}", notes: db.prepare("SELECT text FROM notes").all().map((n) => n.text) })); })
  .listen(Number(process.argv.at(-1)), "127.0.0.1");
`);
  return root;
}

beforeEach(async () => {
  here = process.cwd();
  brain = process.env.BRAIN_HOME;
  work = mkdtempSync(join(tmpdir(), "apart-"));
  process.env.BRAIN_HOME = join(work, "brain");
  port = await freePort();
  lines = [];
});
afterEach(async () => {
  process.chdir(here);
  for (const v of ["garden-1.0.0", "garden-2.0.0"]) if (existsSync(join(work, v))) await run(join(work, v), "stop");
  if (brain === undefined) delete process.env.BRAIN_HOME;
  else process.env.BRAIN_HOME = brain;
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("a package's data", () => {
  it("lives out of the folder: the folder deleted, the next one finds it", async () => {
    const one = extract("1.0.0");
    expect(await run(one, "open")).toBe(0);
    expect(dataIs(one, home())).toBe("apart");
    expect(await run(one, "stop")).toBe(0);
    note(one, "tomatoes");
    expect(await run(one, "copy")).toBe(0);
    rmSync(one, { recursive: true });
    expect(existsSync(join(home(), "app.db"))).toBe(true);
    const again = extract("1.0.0");
    expect(await run(again, "open")).toBe(0);
    expect((await health()).notes).toEqual(["tomatoes"]);
    expect(copiesOf(readConfig(again))).toHaveLength(1);
  });

  it("moves out of a folder that had it, its server running, with the files beside the store", async () => {
    const one = extract("1.0.0");
    rmSync(join(one, "release.json")); // as before this rule: the data in the folder
    note(one, "leeks");
    writeFileSync(join(one, "data", "photo.jpg"), "a picture");
    expect(await run(one, "open")).toBe(0);
    writeFileSync(join(one, "release.json"), '{ "app": "garden" }');
    expect(await run(one, "copy")).toBe(0); // only an opening moves it
    expect(dataIs(one, home())).toBe("own");
    expect(await run(one, "open")).toBe(0);
    expect(says()).toContain("its data is now in");
    expect((await health()).notes).toEqual(["leeks"]);
    expect(readFileSync(join(home(), "photo.jpg"), "utf8")).toBe("a picture");
    expect(dataIs(one, home())).toBe("apart");
  });

  it("a newer version in a folder of its own takes over the one that runs", async () => {
    const one = extract("1.0.0"), two = extract("2.0.0");
    note(one, "peas");
    expect(await run(one, "open")).toBe(0);
    expect(await run(two, "open")).toBe(0);
    expect(await health()).toEqual({ app: "garden", version: "2.0.0", notes: ["peas"] });
    expect(await run(one, "stop")).toBe(0);
    await expect(health()).rejects.toThrow();
  });

  it("two sets are never merged: the folder keeps its own, and says so", async () => {
    mkdirSync(home(), { recursive: true });
    writeFileSync(join(home(), "app.db"), "another garden");
    const one = extract("1.0.0");
    note(one, "beans");
    expect(await run(one, "open")).toBe(0);
    expect(says()).toContain("ITS DATA IS IN THIS FOLDER");
    expect((await health()).notes).toEqual(["beans"]);
    expect(readFileSync(join(home(), "app.db"), "utf8")).toBe("another garden");
  });

  it("stays when the app is taken off, and goes when its erasure is asked by name", async () => {
    const one = extract("1.0.0");
    note(one, "figs");
    await run(one, "open");
    await run(one, "copy");
    expect(await run(one, "uninstall")).toBe(0);
    expect(says()).toContain(`its data stays in ${home()}`);
    expect(await run(one, "uninstall", "--apply")).toBe(0);
    expect(existsSync(one)).toBe(false);
    expect(existsSync(join(home(), "app.db"))).toBe(true);
    const again = extract("1.0.0"), copies = readConfig(again).copies;
    await run(again, "open");
    expect((await health()).notes).toEqual(["figs"]);
    expect(await run(again, "uninstall", "--erase-data", "garden", "--apply")).toBe(0);
    expect([existsSync(home()), existsSync(copies), existsSync(again)]).toEqual([false, false, false]);
  });

  it("a clone of the code keeps its data where it was", () => {
    const one = extract("1.0.0");
    mkdirSync(join(one, ".git"));
    expect(isPackage(one, "garden")).toBe(false);
    expect(readConfig(one).apart).toBeNull();
    rmSync(join(one, ".git"), { recursive: true });
    expect(isPackage(one, "other")).toBe(false);
    writeFileSync(join(one, "release.json"), "{");
    expect(isPackage(one, "garden")).toBe(false);
  });

  it("leaves a link someone else made, and one that leads nowhere is made good", () => {
    const one = extract("1.0.0"), disk = join(work, "disk");
    mkdirSync(disk);
    symlinkSync(disk, join(one, "data"), "junction");
    expect(putApart(one, home(), true).why).toContain("as someone chose");
    rmSync(join(one, "data"));
    symlinkSync(home(), join(one, "data"), "junction");
    expect(dataIs(one, home())).toBe("apart");
    expect(putApart(one, home(), false)).toEqual({ done: "apart" });
    expect(existsSync(home())).toBe(true);
  });

  it("waits for a folder Windows still holds, a moment and no more, and for nothing else", () => {
    const from = join(work, "from"), to = join(work, "to");
    mkdirSync(from);
    let tries = 0;
    const held = (code: string, times: number) => (a: string, b: string) => {
      if (++tries <= times) throw Object.assign(new Error(`${code}: held`), { code });
      renameSync(a, b);
    };
    renameWhenFree(from, to, 5000, held("EPERM", 3));
    expect([tries, existsSync(from), existsSync(to)]).toEqual([4, false, true]);
    tries = 0;
    expect(() => renameWhenFree(to, from, 250, held("EBUSY", 1000))).toThrow("held");
    expect([tries > 1, tries < 10, existsSync(to)]).toEqual([true, true, true]);
    tries = 0;
    expect(() => renameWhenFree(to, from, 5000, held("ENOSPC", 1))).toThrow("held");
    expect(tries).toBe(1);
  });

  it("goes to another disk by a compared copy, and is left whole when it cannot go", () => {
    const from = join(work, "from"), to = join(work, "to");
    mkdirSync(join(from, "photos"), { recursive: true });
    writeFileSync(join(from, "photos", "a.jpg"), "a");
    const other = (busy: boolean) => (a: string, b: string) => {
      if (b === to) throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
      if (busy) throw Object.assign(new Error("in use"), { code: "EBUSY" });
      renameSync(a, b);
    };
    expect(() => moveFolder(from, to, other(true))).toThrow("in use");
    expect([existsSync(to), existsSync(join(from, "photos", "a.jpg"))]).toEqual([false, true]);
    expect(moveFolder(from, to, other(false))).toBeNull();
    expect(readFileSync(join(to, "photos", "a.jpg"), "utf8")).toBe("a");
    expect(existsSync(from)).toBe(false);
  });

  it("is moved all the same when the former copy cannot be erased, and says where it is", () => {
    const from = join(work, "from"), to = join(work, "to");
    mkdirSync(from);
    writeFileSync(join(from, "app.db"), "plums");
    const far = (a: string, b: string) => {
      if (b === to) throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
      renameSync(a, b);
    };
    // Before, this failure undid the link while the data was already at its new place: the app then opened empty.
    expect(moveFolder(from, to, far, () => { throw Object.assign(new Error("held"), { code: "EPERM" }); })).toBe(`${from}.moved`);
    expect([readFileSync(join(to, "app.db"), "utf8"), existsSync(from), existsSync(`${from}.moved`)]).toEqual(["plums", false, true]);
  });
});
