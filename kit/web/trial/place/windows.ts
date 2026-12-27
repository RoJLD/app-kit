// The whole life of an app on a real Windows account, with no hub (ADR-2026-12-26-kit-uninstall): installed by
// install.ps1 -Alone from a git repository, opened by its icon, updated, a broken version gone back from, taken off by the
// command Windows' list of apps holds, installed again, its data given back. Invented data, a folder of its own; at the end
// nothing is left. It shows icons and a line in the list of apps while it runs.
//
//   pnpm trial:windows <an empty folder>
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { answers, compare, visitor } from "./ask.mjs";
import { APP, layApp, NAME } from "./lay.ts";

if (process.platform !== "win32" || !process.argv[2]) throw new Error("under Windows: pnpm trial:windows <an empty folder>");
const work = resolve(process.argv[2]);
const mark = join(work, "trial-of-the-kit.txt");
if (existsSync(mark)) rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); // a former trial cut short
mkdirSync(work, { recursive: true });
if (readdirSync(work).length) throw new Error(`${work} is not empty`);
writeFileSync(mark, "A trial of the app kit, on invented data: this folder can be deleted.\n");
// What outlives the app's folder goes in the trial's own.
process.env.BRAIN_HOME = join(work, "brain");
const PORT = 8799, BASE = `http://127.0.0.1:${PORT}`;
const dev = join(work, "dev"), root = join(work, "Mes apps", "Carnet");
const LIST = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
const step = (s: string) => console.log(`\n== ${s}`);
const must = (ok: unknown, what: string) => { if (!ok) throw new Error(`NOT SO: ${what}`); console.log(`  ok  ${what}`); };

function run(command: string, args: string[], cwd = work, code = 0, verbatim = false): string {
  const r = spawnSync(command, args, { cwd, encoding: "utf8", windowsVerbatimArguments: verbatim });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  if (r.status !== code) throw new Error(`${command} ${args.join(" ")}: exit ${r.status}\n${out}`);
  return out;
}
const git = (cwd: string, ...a: string[]) => run("git", ["-c", "user.name=trial", "-c", "user.email=trial@example.org", "-c", "core.autocrlf=false", ...a], cwd);
const ps = (command: string) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${command}`]).trim();
const app = (...a: string[]) => run(process.execPath, ["--no-warnings", join(root, "tools", "app.mjs"), ...a]);
const install = (...a: string[]) => run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "install.ps1"), "-Alone", ...a]);
const health = () => fetch(`${BASE}/api/health`).then((r) => r.ok, () => false);
const until = async (want: boolean) => { for (let i = 0; i < 60 && (await health()) !== want; i++) await new Promise((r) => setTimeout(r, 500)); return (await health()) === want; };
/** The key of the app in Windows' list; "" when it is not there. */
const listed = () => spawnSync("reg.exe", ["query", LIST], { encoding: "utf8" }).stdout.split(/\r?\n/).find((l) => l.includes(`HubApp-${APP}-`))?.trim() ?? "";
const value = (n: string) => ps(`(Get-ItemProperty -LiteralPath 'Registry::${listed().replace("HKEY_CURRENT_USER", "HKEY_CURRENT_USER")}').${n}`);
const [desktop, programs] = ps("[Environment]::GetFolderPath('Desktop'); [Environment]::GetFolderPath('Programs')").split(/\r?\n/).map((l) => l.trim());
const icon = join(desktop!, `${NAME}.lnk`), menu = join(programs!, NAME);
must(!existsSync(icon) && !existsSync(menu) && !listed() && !(await health()), "nothing of the trial is here yet");

function publish(what: string, change?: () => void): void {
  change?.();
  git(dev, "add", "-A");
  git(dev, "commit", "-q", "-m", what);
  git(dev, "push", "-q", "origin", "main");
}
const clone = () => { mkdirSync(join(work, "Mes apps"), { recursive: true }); git(work, "clone", "-q", join(work, "origin.git"), root); };

let whole = false;
try {
  step("published, cloned, installed by its script");
  git(work, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(work, "clone", "-q", join(work, "origin.git"), dev);
  git(dev, "checkout", "-q", "-B", "main");
  layApp(dev);
  run("cmd.exe", ["/d", "/c", "pnpm", "install", "--lockfile-only"], dev);
  publish("The first version");
  clone();
  must(/\d+ step\(s\) to do/.test(install()), "the plan says what is to do");
  must(!existsSync(icon) && !listed(), "the plan does nothing");
  install("-Apply");
  must(existsSync(icon) && readdirSync(menu).length === 3, "the icon on the desktop, three in the Start menu");
  must(value("DisplayName") === NAME && value("DisplayVersion") === "0.0.1", "in Windows' list of apps, with its name and version");
  must(!/\[todo\]/.test(install()), "installed again: nothing to do");

  step("opened by its icon, with invented data and a picture");
  ps(`Start-Process -FilePath '${icon.replaceAll("'", "''")}'`);
  must(await until(true), "the icon starts the app");
  const ask = await visitor(BASE);
  for (let i = 1; i <= 12; i++) await ask("/api/notes", { method: "POST", body: { text: `Note ${i}, l'été`, labels: ["essai"], picture: Buffer.alloc(3000, i).toString("hex") } });
  mkdirSync(join(root, "data", "photos"));
  writeFileSync(join(root, "data", "photos", "à côté.jpg"), Buffer.alloc(50_000, 7));
  let before = await answers(ask);

  step("a new version, then a broken one");
  publish("A second version", () => writeFileSync(join(dev, "package.json"), readFileSync(join(dev, "package.json"), "utf8").replace("0.0.1", "0.0.2")));
  app("update", "--apply");
  must(compare(before, await answers(ask)) > 0 && readFileSync(join(root, "package.json"), "utf8").includes("0.0.2"), "updated, running, the data the same");
  const server = join(dev, "src", "node", "server.ts"), good = readFileSync(server, "utf8");
  publish("A broken version", () => writeFileSync(server, good.replace("const { app, opening }", 'raw.exec("DELETE FROM notes"); throw new Error("a bad day");\nconst { app, opening }')));
  const said = run(process.execPath, ["--no-warnings", join(root, "tools", "app.mjs"), "update", "--apply"], work, 1);
  must(said.includes("the former version and its data are back"), "the broken version is refused");
  must(compare(before, await answers(ask)) > 0, "the former version runs, the data the same");
  publish("The version mended", () => writeFileSync(server, good));
  app("update", "--apply");
  install("-Apply");
  must(value("DisplayVersion") === "0.0.2", "the list has the new version");
  before = await answers(ask);

  step("taken off by the command in Windows' list, while it runs");
  // As Windows runs it, but for the window that waits to be read.
  const command = value("QuietUninstallString");
  must(value("UninstallString").includes(command), "the button's command is this one, in a window");
  run("cmd.exe", ["/d", "/s", "/c", `"${command}"`], work, 0, true);
  must(await until(false), "it no longer runs");
  must(!existsSync(root) && !readdirSync(join(work, "Mes apps")).length, "its folder is gone");
  must(!existsSync(icon) && !existsSync(menu) && !listed(), "its icons and its line in the list are gone");
  const keptIn = join(work, "brain", "app-data-kept", APP), kept = join(keptIn, readdirSync(keptIn)[0]!);
  must(existsSync(join(kept, "store.db")) && existsSync(join(kept, "data", "photos", "à côté.jpg")), "its data is kept, the photo beside it too");

  step("installed again, its data given back");
  clone();
  install("-Apply");
  app("restore", kept, "--apply");
  app("open", "--no-window");
  must(compare(before, await answers(ask)) > 0, "the same answers as before");
  must(readFileSync(join(root, "data", "photos", "à côté.jpg")).equals(Buffer.alloc(50_000, 7)), "the same photo");

  step("taken off with its data");
  run(process.execPath, ["--no-warnings", join(root, "tools", "app.mjs"), "uninstall", "--erase-data", "autre", "--apply"], work, 2);
  must(existsSync(root), "another name erases nothing");
  app("uninstall", "--erase-data", APP, "--apply");
  must(!existsSync(root) && !existsSync(join(work, "brain", "app-copies", APP)) || !readdirSync(join(work, "brain", "app-copies", APP)).length, "the folder, the data and its copies are gone");
  whole = true;
} finally {
  if (existsSync(join(root, "tools", "app.mjs"))) spawnSync(process.execPath, ["--no-warnings", join(root, "tools", "app.mjs"), "stop"]);
  rmSync(icon, { force: true });
  rmSync(menu, { recursive: true, force: true });
  const line = listed();
  if (line) spawnSync("reg.exe", ["delete", line, "/f"]);
}
if (whole) {
  process.chdir(join(work, ".."));
  rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  console.log("\nall of it, on this Windows; nothing is left of the trial");
}
