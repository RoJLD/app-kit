// A hub's common server and its demo (hub/serve, hub/demo): what each hub had copied, tried once here for all of them.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { DEMO_READY, inventedReads } from "../src/hub/demo.ts";
import { createHubReads, isRow, textOf, type HubRead } from "../src/hub/reads.ts";
import { appRoot, hubServer, type HubAbout } from "../src/hub/serve.ts";

const PORT = 8991;
const dirs: string[] = [];
const app = (): string => {
  const root = mkdtempSync(join(tmpdir(), "hub-serve-"));
  dirs.push(root);
  for (const d of ["web", "ui", "src/node", "vendor/hub-web-kit/src/client"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "package.json"), '{"version":"1.2.3","type":"module"}');
  writeFileSync(join(root, "kit.json"), '{"kit_version":"9.9.9"}');
  writeFileSync(join(root, "web", "index.html"), "<p>page</p>");
  writeFileSync(join(root, "ui", "base.css"), "p{}");
  writeFileSync(join(root, "vendor/hub-web-kit/src/client/hubs.js"), "export {};");
  return root;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })));

let ran = 0;
const READS: Record<string, HubRead> = { beds: { program: "le jardin", run: async () => { ran++; return {}; }, shape: (d) => ({ name: isRow(d) ? textOf(d.name) : "" }) } };
const INVENTED = { beds: { name: "Tomates", place: "/srv/invented" } };
const asked = (server: Hono) => (path: string, headers: Record<string, string> = {}) => server.request(`http://127.0.0.1:${PORT}${path}`, { headers: { host: `127.0.0.1:${PORT}`, ...headers } });

describe("the server", () => {
  const made = (more: Partial<HubAbout> = {}) => {
    const reads = createHubReads({ reads: inventedReads(READS, INVENTED) });
    return { reads, get: asked(hubServer({ id: "garden", label: "Jardin", root: app(), reads, port: PORT, env: {}, ...more })) };
  };

  it("serves the page, the UI layer, the page modules, its health and its reads", async () => {
    const { reads, get } = made();
    for (const [path, text] of [["/", "<p>page</p>"], ["/ui/base.css", "p{}"], ["/kit/hubs.js", "export {};"]] as const) expect(await (await get(path)).text()).toBe(text);
    expect(await (await get("/api/health")).json()).toEqual({ ok: true, app: "garden" });
    expect(await (await get("/api/reads/beds")).json()).toMatchObject({ data: null });
    await reads.idle();
    const text = await (await get("/api/reads/beds")).text();
    expect(JSON.parse(text)).toMatchObject({ data: { name: "Tomates" }, error: null });
    expect(text).not.toContain("/srv/invented");
  });

  it("serves its card, with its versions, and the menu and the switch that say no hub started it", async () => {
    const { get } = made();
    expect(await (await get("/api/hub/card")).json()).toMatchObject({ id: "garden", label: "Jardin", version: "1.2.3", kit_version: "9.9.9", search: false, waiting: null });
    expect((await get("/api/hub/hubs")).status).toBe(503);
    expect(await (await get("/api/hub/keep")).json()).toMatchObject({ available: false });
    for (const path of ["/api/hub/card", "/api/reads/beds", "/api/hub/hubs", "/api/hub/keep"]) expect((await get(path, { "sec-fetch-site": "cross-site" })).status, path).toBe(403);
  });

  it("takes a hub's own health, search, count and routes", async () => {
    const routes = new Hono().get("/api/own", (c) => c.json({ own: 1 })).get("/api/health", (c) => c.json({ ok: true, beds: 3 }));
    const { get } = made({ search: true, waiting: () => 4, routes });
    expect(await (await get("/api/health")).json()).toEqual({ ok: true, beds: 3 });
    expect(await (await get("/api/hub/card")).json()).toMatchObject({ search: true, waiting: 4 });
    expect(await (await get("/api/own")).json()).toEqual({ own: 1 });
  });

  it("finds the app's folder from a source or from the bundle", () => {
    const root = app();
    for (const file of ["src/node/server.ts", "dist/server.js", "src/app.ts"]) expect(appRoot(pathToFileURL(join(root, file)).href)).toBe(root);
  });
});

describe("the demo", () => {
  it("runs no program, and says which read has no document", async () => {
    ran = 0;
    const reads = createHubReads({ reads: inventedReads(READS, INVENTED) });
    reads.again("beds");
    await reads.idle();
    expect([reads.peek("beds").data, ran]).toEqual([{ name: "Tomates" }, 0]);
    expect(() => inventedReads(READS, {})).toThrow("no invented document for the read beds");
  });
});

const freePort = () => new Promise<number>((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); }); });
const from = (rel: string) => JSON.stringify(new URL(`../src/hub/${rel}`, import.meta.url).href);
/** The hub as a program of its own: started, asked, stopped. */
async function started(root: string, code: string, env: Record<string, string>, path: string): Promise<Record<string, unknown>> {
  const file = join(root, "src", "node", "run.ts"), port = await freePort();
  writeFileSync(file, code);
  const child = spawn(process.execPath, [file, "--port", String(port)], { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  child.stderr.on("data", (d: Buffer) => { err += d.toString(); });
  try {
    for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
      if (child.exitCode !== null) break;
      const answer = await fetch(`http://127.0.0.1:${port}${path}`).then((r) => r.json(), () => null);
      if (answer) return answer as Record<string, unknown>;
    }
    throw new Error(`not started: ${err}`);
  } finally {
    const gone = new Promise((r) => child.once("exit", r));
    if (child.exitCode === null) { child.kill(); await gone; }
  }
}

describe("a hub started", () => {
  const about = `{ id: "garden", label: "Jardin", root: appRoot(import.meta.url) }`;
  const reads = `{ beds: { program: "p", run: async () => ({ name: "vrai" }), shape: (d) => d } }`;

  it("listens on the port asked for, with its real reads", async () => {
    const code = `import { appRoot, startHub } from ${from("serve.ts")};\nstartHub(${about}, ${reads}, { envVar: "GARDEN_PORT", fallback: 1 });`;
    expect(await started(app(), code, {}, "/api/health")).toEqual({ ok: true, app: "garden" });
  }, 60_000);

  it("has its demo's lists at the first question when it is asked to be ready", async () => {
    const code = `import { appRoot } from ${from("serve.ts")};\nimport { startDemo } from ${from("demo.ts")};\nawait startDemo(${about}, ${reads}, { beds: { name: "inventé" } }, { envVar: "GARDEN_DEMO_PORT", fallback: 1 });`;
    expect(await started(app(), code, { [DEMO_READY]: "1" }, "/api/reads/beds")).toMatchObject({ data: { name: "inventé" } });
    expect(await started(app(), code, {}, "/api/reads/beds")).toMatchObject({ data: null });
  }, 60_000);
});
