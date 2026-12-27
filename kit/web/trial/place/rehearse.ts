// The places tried for real on this computer (ADR-2026-12-26-kit-place), on invented data in a temporary folder:
// the app installed, copied, lost and restored; then on Cloudflare's own local runtime, with no account; and the folder
// for a server made, which trial/place/server.sh tries on a throwaway Linux.
//
//   pnpm trial:place [<an empty folder to work in>]
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "../../src/ai/node.ts";
import { Cloudflare, WRANGLER } from "../../src/alone/cloudflare.ts";
import { readConfig } from "../../src/alone/config.ts";
import { runAlone } from "../../src/alone/index.ts";
import { answers, compare, visitor } from "./ask.mjs";
import { layApp } from "./lay.ts";

const ORIGIN = "https://carnet.example.org";
const PORT = 8799;
const CLOUD = 8798;
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const work = process.argv[2] ?? mkdtempSync(join(tmpdir(), "place-"));
const win = process.platform === "win32";
process.env.BRAIN_HOME = join(work, "brain"); // the copies, in the trial's own folder
const step = (s: string) => console.log(`\n== ${s}`);

function pnpm(cwd: string, ...args: string[]): void {
  const r = win ? spawnSync("cmd.exe", ["/d", "/c", "pnpm", ...args], { cwd, stdio: "inherit" }) : spawnSync("pnpm", args, { cwd, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`pnpm ${args.join(" ")} failed`);
}

/** The app as an owner has it, its dependencies and its bundle. */
function lay(name: string): string {
  const root = join(work, name);
  layApp(root);
  pnpm(root, "install", "--silent");
  pnpm(root, "build");
  return root;
}

async function run(root: string, ...argv: string[]): Promise<string[]> {
  const lines: string[] = [];
  const code = await runAlone(root, argv, { say: (l) => { lines.push(l); console.log(`  ${l}`); }, show: () => {} });
  if (code !== 0) throw new Error(`${argv.join(" ")}: exit ${code}`);
  return lines;
}
const found = (lines: string[], what: RegExp) => {
  const m = lines.map((l) => what.exec(l)).find(Boolean);
  if (!m) throw new Error(`no ${what} in what it said`);
  return m[1]!;
};

/** The app on Cloudflare's local runtime, as rehearsed. */
async function serve(folder: string, status = 200): Promise<() => void> {
  const args = ["dlx", WRANGLER, "dev", "--port", String(CLOUD), "--host", new URL(ORIGIN).host, "--upstream-protocol", "https"];
  const child = win ? spawn("cmd.exe", ["/d", "/c", "pnpm", ...args], { cwd: folder, stdio: "ignore" }) : spawn("pnpm", args, { cwd: folder, stdio: "ignore", detached: true });
  const stop = () => void (win ? spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" }) : process.kill(-child.pid!));
  for (let i = 0; i < 90; i++) {
    const up = await visitor(`http://127.0.0.1:${CLOUD}`, { origin: ORIGIN }).then((ask) => ask("/api/health")).catch(() => null);
    if (up?.status === status) return stop;
    await new Promise((r) => setTimeout(r, 1000));
  }
  stop();
  throw new Error("Cloudflare's local runtime does not answer");
}

step("installed on this computer, with invented data");
const first = lay("carnet");
await run(first, "open", "--no-window");
const local = await visitor(`http://127.0.0.1:${PORT}`);
for (let i = 1; i <= 40; i++) {
  await local("/api/notes", {
    method: "POST",
    body: { text: `Note ${i} : l'été au cœur du jardin ;\n-- « ${"🌱".repeat(i % 4)} »`, mood: i / 7, labels: ["jardin", `mois-${i % 12}`], ...(i % 3 ? {} : { picture: Buffer.from(Array.from({ length: 4000 + i }, (_, n) => (n * i) % 256)).toString("hex") }) },
  });
}
for (const id of [7, 40]) await local(`/api/notes/${id}`, { method: "DELETE" });
const before = await answers(local);
console.log(`  ${Object.keys(before).length} answers kept`);

step("network: the data lost, then restored from the copy");
const copy = found(await run(first, "copy"), /: (.*\.db)$/);
const kept = join(work, "copy.db");
cpSync(copy, kept);
await local("/api/notes/1", { method: "DELETE" });
await run(first, "restore", kept);
await run(first, "restore", kept, "--apply");
console.log(`  ${compare(before, await answers(local))} answers, all the same`);
await run(first, "stop");
rmSync(first, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
console.log("  the whole folder erased; installed again from the code and the copy");
const root = lay("carnet");
await run(root, "restore", kept, "--apply");
await run(root, "open", "--no-window");
console.log(`  ${compare(before, await answers(local))} answers, all the same`);

step("Cloudflare: rehearsed on its own runtime, with no account");
const said = await run(root, "place", "cloudflare", "--at", ORIGIN, "--name", "Camille", "--rehearse");
const cfg = readConfig(root);
const cloud = new Cloudflare(cfg, { exec: execFile, platform: process.platform, origin: ORIGIN, rehearse: true });
let stop = await serve(cloud.folder);
let after: Record<string, string>;
try {
  const there = await visitor(`http://127.0.0.1:${CLOUD}`, { origin: ORIGIN, key: found(said, /#key=(\S+)$/) });
  console.log(`  a stranger is refused; the owner enters; ${compare(before, await answers(there))} answers, all the same`);
  const added = await there("/api/notes", { method: "POST", body: { text: "Écrite sur Cloudflare", labels: ["ajout"] } });
  if (JSON.parse(added.text).id !== 41) throw new Error(`the next number is ${added.text}, not 41`);
  after = await answers(there);
} finally {
  stop();
}
await new Promise((r) => setTimeout(r, 2000));

step("Cloudflare: its data copied here, its database lost, and restored there and here");
const back = await cloud.pull();
await cloud.fill(back);
await cloud.close();
stop = await serve(cloud.folder, 403);
stop();
console.log("  closed, it answers nobody");
await new Promise((r) => setTimeout(r, 2000));
if ((await cloud.level()) !== "me") throw new Error("closed, its setting does not say so");
await cloud.putBack("internet");
if ((await cloud.level()) !== "internet") throw new Error("opened again, its setting does not say so");
const key = await cloud.ownerKey(cfg.localUser);
stop = await serve(cloud.folder);
try {
  const there = await visitor(`http://127.0.0.1:${CLOUD}`, { origin: ORIGIN, key });
  console.log(`  in a new database there: ${compare(after, await answers(there))} answers, all the same`);
} finally {
  stop();
}
await run(root, "restore", back, "--apply");
console.log(`  here: ${compare(after, await answers(local))} answers, all the same`);

step("server: the folder to carry");
await run(root, "place", "server", "--at", ORIGIN, "--name", "Camille", "--apply");
writeFileSync(join(work, "answers.json"), JSON.stringify(after));
console.log(`  ${join(root, "data", "place", "carnet-essai-server")}: ${readdirSync(join(root, "data", "place", "carnet-essai-server")).join(", ")}`);
console.log(`  next, on a throwaway Linux, as root: sh ${here("server.sh")} <that folder> ${join(work, "answers.json")}`);
