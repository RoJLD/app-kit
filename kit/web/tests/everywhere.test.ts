// « Erase everywhere » (../src/alone/everywhere.ts), over real folders: what goes on this computer, what stays and is only
// named. The hub's command is played; its answer has the shape of hub.ps1 backup -Json.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Exec } from "../src/ai/node.ts";
import { runAlone } from "../src/alone/index.ts";
import { HUB_FOLDER } from "../src/hub/folder.ts";

let work: string, root: string, brain: string, hub: string, cache: string, lines: string[], backup: { code: number; out: string };
const home = process.cwd();
const put = (file: string, text = "x") => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
const says = () => lines.join("\n");
const exec: Exec = async (command, args) => {
  const out = (o: string, code = 0) => ({ code, out: o, err: "" });
  if (command !== "pwsh") return out("");
  if (args.includes("backup")) return { ...backup, err: "" };
  if (args.includes("apps.garden.root")) return out(JSON.stringify({ value: root }));
  return out("");
};
const run = (...argv: string[]) => runAlone(root, argv, { exec, platform: "linux", say: (l) => lines.push(l) });
const answer = (more: object) => ({ code: 0, out: `WARNING: something\n${JSON.stringify({ dir: join(work, "backups"), apps: [{ id: "garden", keep_days: 14 }], copies: [], ...more }, null, 2)}` });

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "everywhere-"));
  [root, brain, hub, cache, lines] = [join(work, "garden"), join(work, "brain"), join(work, "hub"), join(work, "cache"), []];
  vi.stubEnv("BRAIN_HOME", brain); vi.stubEnv("LOCALAPPDATA", cache); vi.stubEnv("HUB_APP_COPIES", "");
  put(join(root, "package.json"), '{ "version": "1.0.0" }');
  put(join(root, "kit.json"), JSON.stringify({ app: "garden", alone: { port: 18739, store: "data/app.db" } }));
  mkdirSync(join(root, "data"));
  const db = new DatabaseSync(join(root, "data", "app.db")); db.exec("CREATE TABLE notes (text TEXT)"); db.close();
  backup = answer({});
});
afterEach(() => { process.chdir(home); vi.unstubAllEnvs(); rmSync(work, { recursive: true, force: true }); });

const link = () => {
  put(join(hub, "hub.ps1")); put(join(root, "data", "alone.json"), JSON.stringify({ hub, machine: "HERE" }));
  put(join(hub, "machines", "HERE.json"), JSON.stringify({ apps: { garden: { root } } }));
  put(join(hub, "machines", "LAPTOP.json"), JSON.stringify({ apps: { garden: { root: "D:\\apps\\garden" } } }));
  put(join(hub, "machines", "SERVER.json"), JSON.stringify({ apps: { kitchen: { root: "/srv/kitchen" } } }));
  put(join(hub, "machines", "BROKEN.json"), "{");
};

it("erases what this computer holds of the app, and nothing of another one", async () => {
  link();
  const gone = [join(brain, "app-copies", "garden", "other-folder", "a.db"), join(brain, "app-data-kept", "garden", "t", "kept.json"), join(brain, "app-package-data", "garden", "app.db"),
    join(work, "backups", "garden", "2026-12-26", "a.db"), join(cache, HUB_FOLDER, "backups", "garden", "2026-12-01", "a.db")].map((f) => put(f));
  const stays = [join(brain, "app-copies", "kitchen", "a.db"), join(brain, "app-data-kept", "kitchen", "a"), join(work, "backups", "kitchen", "a.db")].map((f) => put(f));
  expect(await run("uninstall", "--erase-everywhere", "garden")).toBe(0);
  for (const f of gone) expect(existsSync(f)).toBe(true);
  expect(says()).toMatch(/NOT erased by this command[\s\S]*a plan only/);
  expect(existsSync(join(brain, "app-erased"))).toBe(false);
  expect(await run("uninstall", "--erase-everywhere", "garden", "--apply")).toBe(0);
  expect([existsSync(root), ...gone.map((f) => existsSync(f))]).toEqual([false, ...gone.map(() => false)]);
  expect(stays.every((f) => existsSync(f))).toBe(true);
});

it("names the other machines of the hub and leaves the list in a file, with nothing of the data", async () => {
  link();
  await run("uninstall", "--erase-everywhere", "garden", "--apply");
  const [file] = readdirSync(join(brain, "app-erased")), list = readFileSync(join(brain, "app-erased", file!), "utf8");
  expect(list).toContain("[ ] On LAPTOP, in D:\\apps\\garden: node tools/app.mjs uninstall --erase-everywhere garden");
  expect(list).not.toMatch(/HERE|SERVER|BROKEN/);
  expect(list).toMatch(/Phones and browsers[\s\S]*A former backup put back/);
  expect(says()).toContain(file);
});

it("says of each encrypted copy whether the app goes from it, and passes over one it was never on", async () => {
  link();
  const copies = [{ name: "disk", repo: "E:\\copies", offsite: false }, { name: "key", repo: "F:\\k", offsite: true, occasional: true, not_on: ["garden"] }];
  backup = answer({ copies });
  await run("uninstall", "--erase-everywhere", "garden");
  expect(says()).toMatch(/« disk », E:\\copies: Run « \.\\hub\.ps1 backup -Apply »/);
  expect(says()).not.toContain("« key »");
  lines = [];
  backup = answer({ copies: [{ ...copies[1], not_on: [] }], apps: [{ id: "garden", keep_days: null }] });
  await run("uninstall", "--erase-everywhere", "garden");
  expect(says()).toMatch(/« key », F:\\k \(off site\): its former days stay there, up to twelve months/);
  lines = [];
  backup = { code: 1, out: "error: node is required" };
  await run("uninstall", "--erase-everywhere", "garden");
  expect(says()).toContain("The hub's backup did not answer");
});

it("only names a folder that may not be the app's alone", async () => {
  const common = join(work, "common"), photo = put(join(common, "garden", "ab", "photo"));
  put(join(cache, HUB_FOLDER, "files.json"), JSON.stringify({ common }));
  const chosen = put(join(work, "chosen", "seeds.csv"));
  vi.stubEnv("GARDEN_DATA", join(work, "chosen"));
  put(join(root, "kit.json"), JSON.stringify({ app: "garden", alone: { port: 18739, store: "data/app.db", folder: { env: "GARDEN_DATA", app_data: "garden" } } }));
  expect(await run("uninstall", "--erase-everywhere", "garden", "--apply")).toBe(0);
  expect([existsSync(photo), existsSync(chosen)]).toEqual([true, true]);
  expect(says()).toContain(join(common, "garden"));
  expect(says()).toContain(`${join(work, "chosen")}: its data`);
});

it("erases the app's own folder in the brain's app-data", async () => {
  const seeds = put(join(brain, "app-data", "garden", "seeds.csv")), other = put(join(brain, "app-data", "kitchen", "a"));
  put(join(root, "kit.json"), JSON.stringify({ app: "garden", alone: { port: 18739, store: "data/app.db", folder: { env: "GARDEN_DATA", app_data: "garden" } } }));
  expect(await run("uninstall", "--erase-everywhere", "garden", "--apply")).toBe(0);
  expect([existsSync(seeds), existsSync(other)]).toEqual([false, true]);
});

it("is refused without the app's name, and changes nothing", async () => {
  for (const said of ["", "yes", "kitchen"]) expect(await run("uninstall", "--erase-everywhere", said, "--apply")).toBe(2);
  expect(existsSync(join(root, "data", "app.db"))).toBe(true);
});
