// Runs the sign-in's trial and gives a phone its way in: a Cloudflare quick tunnel (no account, a new https address each
// time, gone when this stops), the address drawn as a QR code. `pnpm trial`; README, « Trying the sign-in on a phone ».
//   --origin https://...   an https address that already leads to this machine's --port, instead of the tunnel
//   --local                this machine's own browser alone, at http://localhost:<port>
//   --port N               a free one by default
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { encode } from "uqr";
import { originFrom } from "../src/server/headers.ts";
import { LOOPBACK, startServer } from "../src/server/node.ts";
import { createTrial, type TrialLine } from "./app.ts";

const NAMES: Record<string, string> = {
  open: "Page ouverte",
  create: "Clé créée, liens expiré et déjà utilisé refusés",
  back: "Reconnexion, puis ancien téléphone écarté",
  lost: "Nouvelle clé, place et historique retrouvés",
};

const freePort = () =>
  new Promise<number>((done, fail) => {
    const s = createServer().once("error", fail);
    s.listen(0, LOOPBACK, () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });

/** Dark on light whatever the terminal's colours, or a phone may not read it. */
export function drawQr(text: string): string {
  const { data } = encode(text, { border: 2 });
  const rows: string[] = [];
  for (let y = 0; y < data.length; y += 2) {
    const cells = data[y]!.map((top, x) => (top ? (data[y + 1]?.[x] ? "█" : "▀") : data[y + 1]?.[x] ? "▄" : " "));
    rows.push(`\u001b[30;107m${cells.join("")}\u001b[0m`);
  }
  return rows.join("\n");
}

/** Opens the tunnel; answers its address once Cloudflare holds a connection to it. */
export function openTunnel(port: number, command = process.env.CLOUDFLARED || "cloudflared"): { process: ChildProcess; origin: Promise<string> } {
  // An empty configuration: a machine with a named tunnel of its own would refuse a quick one.
  const dir = mkdtempSync(join(tmpdir(), "kit-trial-"));
  const config = join(dir, "empty.yml");
  writeFileSync(config, "");
  const child = spawn(command, ["tunnel", "--no-autoupdate", "--config", config, "--url", `http://${LOOPBACK}:${port}`], { stdio: ["ignore", "ignore", "pipe"] });
  const origin = new Promise<string>((done, fail) => {
    let said = "";
    child.stderr!.setEncoding("utf8").on("data", (d: string) => {
      said = (said + d).slice(-20_000);
      const found = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/.exec(said);
      if (found && said.includes("Registered tunnel connection")) done(found[0]);
    });
    child.once("error", (e: NodeJS.ErrnoException) => fail(e.code === "ENOENT" ? new Error("cloudflared n'est pas installé ici.\n  Windows : winget install --id Cloudflare.cloudflared\n  puis rouvrez le terminal et relancez.") : e));
    child.once("close", (exit) => fail(new Error(`cloudflared s'est arrêté (${exit}) :\n${said.trim().split("\n").slice(-5).join("\n")}`)));
    setTimeout(() => fail(new Error(`cloudflared n'a pas ouvert le tunnel en une minute :\n${said.trim().split("\n").slice(-5).join("\n")}`)), 60_000).unref();
  });
  child.once("close", () => rmSync(dir, { recursive: true, force: true }));
  return { process: child, origin };
}

async function main() {
  const { values } = parseArgs({ options: { origin: { type: "string" }, local: { type: "boolean" }, port: { type: "string" } } });
  const port = values.port ? Number(values.port) : await freePort();
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`--port : ${values.port} n'est pas un port`);
  let tunnel: ReturnType<typeof openTunnel> | undefined;
  const stop = () => {
    tunnel?.process.kill();
    process.exit();
  };
  process.once("SIGINT", stop).once("SIGTERM", stop);
  let origin = values.local ? `http://localhost:${port}` : values.origin ? originFrom(values.origin, "--origin") : "";
  if (!origin) {
    console.log("J'ouvre une adresse https provisoire...");
    tunnel = openTunnel(port);
    origin = await tunnel.origin.catch((e: unknown) => {
      tunnel?.process.kill();
      throw e;
    });
    tunnel.process.once("exit", () => {
      console.error("Le tunnel s'est fermé : relancez l'essai.");
      process.exit(1);
    });
  }
  const line = ({ step, ok, detail }: TrialLine) => {
    console.log(`${ok ? "OK   " : "ECHEC"}  ${NAMES[step] ?? step}${detail ? `  (${detail})` : ""}`);
    if (step === "lost" && ok) console.log("\nTout est réussi. Ctrl+C arrête l'essai et efface tout.");
  };
  let seen = "";
  const trial = await createTrial({
    origin,
    port,
    onLine: (l, device) => {
      if (device !== seen) console.log(`\nAppareil : ${(seen = device)}`);
      line(l);
    },
  });
  startServer({ fetch: trial.fetch, port }, () => {
    if (!values.local) console.log(`\n${drawQr(trial.address)}`);
    console.log(`\n${values.local ? "Ouvrez dans ce navigateur" : "Scannez avec l'appareil photo du téléphone, ou ouvrez"} :\n${trial.address}\n\nCtrl+C arrête l'essai et efface tout. Le résultat s'affichera ici.`);
  });
}

if (import.meta.main ?? process.argv[1]?.endsWith("start.ts"))
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
