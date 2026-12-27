// A throwaway app with made-up data, for update-asked.test.ts and for a look by hand: a real git repo and its clone, the
// kit's real server, store and page modules, its real update command. Only pnpm is played: its build copies src/server.js.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const KIT = join(import.meta.dirname, "..", "src");
const UI = join(import.meta.dirname, "..", "..", "template", "ui");
const at = (path: string) => JSON.stringify(pathToFileURL(join(KIT, path)).href);

/** The app's server at one version; `more` runs before it listens. */
export const gardenServer = (version: string, more = "") => `
import { join } from "node:path";
import { buildServer, startServer } from ${at("server/node.ts")};
import { openSqlite } from ${at("store/sqlite-node.ts")};
import { createUpdate } from ${at("update/node.ts")};
const root = join(import.meta.dirname, "..");
const port = Number(process.argv.at(-1));
const db = openSqlite(join(root, "data", "app.db"));
db.exec("CREATE TABLE IF NOT EXISTS notes (text TEXT)");
${more}
const update = createUpdate({ root, port, firstMs: 200 });
const { routes } = update;
routes.get("/api/health", (c) => c.json({ ok: true, app: "garden", version: ${JSON.stringify(version)} }));
routes.get("/api/notes", (c) => c.json(db.prepare("SELECT text FROM notes").all().map((r) => r.text)));
const server = buildServer({ routes, port, webRoot: join(root, "web"), mounts: [{ prefix: "/kit", dir: ${JSON.stringify(join(KIT, "client"))} }, { prefix: "/ui", dir: ${JSON.stringify(UI)} }] });
startServer({ fetch: server.fetch, port }, () => update.start());
`;

const APP = `
import { existsSync, mkdirSync, copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runAlone } from ${at("alone/index.ts")};
import { execFile } from ${at("ai/node.ts")};
const root = join(import.meta.dirname, "..");
const exec = async (command, args, o) => {
  if (command !== "pnpm" && command !== "cmd.exe") return execFile(command, args, o);
  if (existsSync(join(root, "src", "no-build"))) return { code: 1, out: "", err: "src/server.js: a made-up error" };
  if (args.at(-1) === "build") { mkdirSync(join(root, "dist"), { recursive: true }); copyFileSync(join(root, "src", "server.js"), join(root, "dist", "server.js")); }
  return { code: 0, out: "", err: "" };
};
const alert = (text) => { mkdirSync(join(root, "data"), { recursive: true }); writeFileSync(join(root, "data", "alert.txt"), text); };
process.exitCode = await runAlone(root, process.argv.slice(2), { exec, alert, show: () => {}, waitMs: 20_000 });
`;

const PAGE = `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Garden</title>
<link rel="stylesheet" href="/ui/tokens.css"><link rel="stylesheet" href="/ui/base.css"></head>
<body class="wrap" style="padding-block:24px"><h1>Garden</h1><p class="mute">Une app jetable, avec des données inventées.</p>
<div class="card"><h2>Version <span id="version">…</span></h2><ul id="notes"></ul></div>
<script type="module" src="/app.js"></script></body></html>`;
const PAGE_JS = `
import { mountUpdate } from "/kit/update.js";
fetch("/api/health").then((r) => r.json()).then((h) => { document.getElementById("version").textContent = h.version; });
fetch("/api/notes").then((r) => r.json()).then((all) => { for (const n of all) document.getElementById("notes").append(Object.assign(document.createElement("li"), { textContent: n })); });
mountUpdate({ app: "Garden" });
`;

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

export interface Garden {
  root: string;
  port: number;
  url: string;
  /** Publishes a version: its server, and other files; answers its commit. */
  publish: (server: string, subject: string, files?: Record<string, string>) => string;
  /** The app's own command, as its icon runs it. */
  app: (...args: string[]) => string;
  head: () => string;
}

export async function makeGarden(work: string): Promise<Garden> {
  const port = await new Promise<number>((ok) => {
    const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); });
  });
  const dev = join(work, "dev"), root = join(work, "garden");
  git(work, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(work, "clone", "-q", "origin.git", "dev");
  git(dev, "checkout", "-qB", "main");
  // This machine may sign every commit, and has a name of its own: neither belongs in a trial.
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.test"], ["commit.gpgsign", "false"], ["core.safecrlf", "false"]] as const) git(dev, "config", k, v);
  const publish: Garden["publish"] = (server, subject, files = {}) => {
    for (const [path, text] of Object.entries({ "src/server.js": server, ...files })) {
      mkdirSync(join(dev, path, ".."), { recursive: true });
      writeFileSync(join(dev, path), text);
    }
    git(dev, "add", "-A");
    git(dev, "commit", "-qm", subject);
    git(dev, "push", "-q", "origin", "main");
    return git(dev, "rev-parse", "HEAD");
  };
  publish(gardenServer("1"), "The first garden", {
    ".gitignore": "data/\ndist/\nnode_modules\n",
    "package.json": '{ "type": "module" }\n',
    "kit.json": JSON.stringify({ app: "garden", alone: { port, store: "data/app.db" } }),
    "tools/app.mjs": APP, "web/index.html": PAGE, "web/app.js": PAGE_JS,
  });
  git(work, "clone", "-q", "origin.git", "garden");
  mkdirSync(join(root, "dist"));
  cpSync(join(root, "src", "server.js"), join(root, "dist", "server.js"));
  return {
    root, port, url: `http://127.0.0.1:${port}`, publish, head: () => git(root, "rev-parse", "HEAD"),
    app: (...args) => {
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("HUB_")));
      env.BRAIN_HOME = join(work, "brain-home"); // where the copies go
      const r = spawnSync(process.execPath, [join(root, "tools", "app.mjs"), ...args], { cwd: root, encoding: "utf8", env, windowsHide: true });
      return r.stdout + r.stderr;
    },
  };
}
