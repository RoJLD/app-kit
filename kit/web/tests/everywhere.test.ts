// « Erase everywhere » (../src/alone/everywhere.ts), over real folders: what goes on this computer, what stays and is only
// named. The hub's command is played; its answer has the shape of hub.ps1 backup -Json.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Exec } from "../src/ai/node.ts";
import { addressOf } from "../src/alone/everywhere.ts";
import { runAlone } from "../src/alone/index.ts";
import { HUB_FOLDER } from "../src/hub/folder.ts";
import { HAS_FILE_MODES } from "../src/testing.ts";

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

it("reads the machines where the hub's data is, and says it when that folder cannot be found", async () => {
  link();
  const data = join(work, "hub-data");
  mkdirSync(join(data, "apps"), { recursive: true });
  put(join(data, "machines", "ATTIC.json"), JSON.stringify({ apps: { garden: { root: "/srv/garden" } } }));
  put(join(hub, "data-dir.local"), data);
  await run("uninstall", "--erase-everywhere", "garden");
  expect(says()).toContain("On ATTIC, in /srv/garden");
  expect(says()).not.toContain("LAPTOP");
  lines.length = 0;
  put(join(hub, "data-dir.local"), join(work, "absent"));
  await run("uninstall", "--erase-everywhere", "garden");
  expect(says()).toContain("list of machines could not be read");
  expect(says()).not.toContain("LAPTOP");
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

// A folder closed to its own owner cannot be emptied: what a program that holds a file does under Windows.
const closed = !HAS_FILE_MODES || process.getuid?.() === 0;
it.skipIf(closed)("never says erased while the app's folder is still there, and leaves the list", async () => {
  const stuck = join(root, "data", "photos");
  put(join(stuck, "a.jpg"));
  chmodSync(stuck, 0o500);
  const leaving = () => readdirSync(work).find((n) => n.includes(".removed-"))!;
  try {
    expect(await run("uninstall", "--erase-everywhere", "garden", "--apply")).toBe(1);
    expect(says()).toContain("NOT ALL its data is erased");
    expect(says()).not.toContain("its data erased from this computer.");
    const [file] = readdirSync(join(brain, "app-erased"));
    const list = readFileSync(join(brain, "app-erased", file!), "utf8");
    expect(list).toMatch(/^garden: taken off this computer on .*, NOT all its data erased here\./);
    expect(list).toContain(`STILL THERE, ${join(work, leaving()).replace(homedir(), "~")}`);
  } finally {
    chmodSync(join(work, leaving(), "data", "photos"), 0o700);
  }
});

it.skipIf(closed)("nor does --erase-data", async () => {
  const stuck = join(root, "data", "photos");
  put(join(stuck, "a.jpg"));
  chmodSync(stuck, 0o500);
  try {
    expect(await run("uninstall", "--erase-data", "garden", "--apply")).toBe(1);
    expect(says()).toMatch(/STILL THERE[\s\S]*NOT ALL its data is erased/);
    expect(says()).not.toContain("taken off, its data erased");
  } finally {
    chmodSync(join(work, readdirSync(work).find((n) => n.includes(".removed-"))!, "data", "photos"), 0o700);
  }
});

it("names the data a link leads to, which stays, and never says that all is erased", async () => {
  const disk = join(work, "disk"), album = put(join(work, "album", "b.jpg"));
  put(join(root, "data", "photos", "a.jpg"));
  symlinkSync(join(work, "album"), join(root, "data", "photos", "album"), "junction");
  expect(await run("uninstall", "--erase-everywhere", "garden")).toBe(0);
  expect(says()).toContain(`${join(work, "album")}: its data leads there by a link`);
  lines = [];
  expect(await run("uninstall", "--erase-everywhere", "garden", "--apply")).toBe(0);
  expect(existsSync(album)).toBe(true);
  expect(says()).toContain("may still be on this computer");
  expect(says()).not.toContain("its data erased from this computer.");
  expect(readFileSync(join(brain, "app-erased", readdirSync(join(brain, "app-erased"))[0]!), "utf8")).toContain("NOT all its data erased here");

  // The whole of data/ on another disk, as someone chose.
  lines = [];
  put(join(root, "package.json"), '{ "version": "1.0.0" }');
  put(join(root, "kit.json"), JSON.stringify({ app: "garden", alone: { port: 18739, store: "data/app.db" } }));
  const store = put(join(disk, "app.db"), "");
  symlinkSync(disk, join(root, "data"), "junction");
  expect(await run("uninstall", "--erase-data", "garden", "--apply")).toBe(0);
  expect(existsSync(store)).toBe(true);
  expect(says()).toContain(`${disk}: its data leads there by a link`);
  expect(says()).not.toContain("taken off, its data erased");
});

it("names a place of copies that is itself a link, or holds one: the link goes, never what is behind it", async () => {
  const far = put(join(work, "far", "a.db")), deep = put(join(work, "deep", "b.db"));
  mkdirSync(join(brain, "app-copies"), { recursive: true });
  symlinkSync(join(work, "far"), join(brain, "app-copies", "garden"), "junction");
  mkdirSync(join(brain, "app-data-kept", "garden"), { recursive: true });
  symlinkSync(join(work, "deep"), join(brain, "app-data-kept", "garden", "old"), "junction");
  expect(await run("uninstall", "--erase-everywhere", "garden", "--apply")).toBe(0);
  expect([existsSync(far), existsSync(deep), existsSync(join(brain, "app-copies", "garden"))]).toEqual([true, true, false]);
  for (const kept of ["far", "deep"]) expect(says()).toContain(`${join(work, kept)}: its data leads there by a link`);
  expect(says()).not.toContain("its data erased from this computer.");
});

it("nor does --erase-data say erased of copies behind a link", async () => {
  const far = put(join(work, "far", "a.db"));
  vi.stubEnv("HUB_APP_COPIES", join(work, "copies"));
  symlinkSync(join(work, "far"), join(work, "copies"), "junction");
  expect(await run("uninstall", "--erase-data", "garden", "--apply")).toBe(0);
  expect(existsSync(far)).toBe(true);
  expect(says()).toContain(`${join(work, "far")}: its data leads there by a link`);
  expect(says()).not.toContain("taken off, its data erased");
});

it("still says erased when a link leads to what goes too", async () => {
  put(join(root, "data", "photos", "a.jpg"));
  symlinkSync(join(root, "data", "photos"), join(root, "data", "album"), "junction");
  expect(await run("uninstall", "--erase-data", "garden", "--apply")).toBe(0);
  expect(says()).toContain("taken off, its data erased");
});

it("shows of a copy's address what is known to be safe, and of an unknown form its kind alone", () => {
  const who = "gardener:s3same@";
  const shown: [string, string][] = [
    ["E:\\copies\\hub", "E:\\copies\\hub"], ["/srv/copies", "/srv/copies"],
    [`rest:https://${who}copies.example.org:8000/garden/?token=s3same#s3same`, "rest:https://copies.example.org:8000/garden/"],
    [`sftp://${who}copies.example.org:22//srv/garden`, "sftp://copies.example.org:22//srv/garden"],
    ["sftp:gardener@copies.example.org:/srv/garden", "sftp:copies.example.org:/srv/garden"],
    // A / or an @ in the password, not encoded: nothing of it is taken for a host.
    ["rest:https://gardener:12/s3same" + "@copies.example.org/garden", "rest:…"], ["rest:https://gardener:s3" + "@same@copies.example.org/garden", "rest:https://copies.example.org/garden"],
    ["sftp:gardener:s3/same" + "@copies.example.org:/srv", "sftp:…"],
    ["rclone:remote,user=gardener,pass=s3same:garden", "rclone:…"], ["s3:s3same@somewhere", "s3:…"], ["s3same", "an address not shown"],
  ];
  for (const [repo, said] of shown) expect(addressOf(repo)).toBe(said);
});

it("says where an encrypted copy is, never who may open it", async () => {
  link();
  backup = answer({ copies: [{ name: "away", repo: "rest:https://gardener:s3same@copies.example.org:8000/garden?token=s3same", offsite: true }] }); // gitleaks:allow an invented address, whose name and password must not come out
  await run("uninstall", "--erase-everywhere", "garden", "--apply");
  const [file] = readdirSync(join(brain, "app-erased"));
  for (const said of [says(), readFileSync(join(brain, "app-erased", file!), "utf8")]) {
    expect(said).toContain("rest:https://copies.example.org:8000/garden");
    expect(said).not.toMatch(/s3same|gardener/);
  }
});

it("is refused without the app's name, and changes nothing", async () => {
  for (const said of ["", "yes", "kitchen"]) expect(await run("uninstall", "--erase-everywhere", said, "--apply")).toBe(2);
  expect(existsSync(join(root, "data", "app.db"))).toBe(true);
});
