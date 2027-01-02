// {name} on this PC: the kit's Node server (@hub/web-kit, ADR-017) on 127.0.0.1, its routes, then web/, the
// devkit, the kit's UI layer under /ui (tokens.css, base.css: ADR-056) and the kit's page modules under /kit (the
// offline outbox, ADR-028; the push helper, ADR-038). The hub starts its bundle (`pnpm build` writes
// dist/server.js; `hub.ps1 launch {id}`, its manifest's launcher) with --port; `pnpm start` runs these sources alone,
// through tsx.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAlerts } from "@hub/web-kit/alerts";
import { loadWays, waysSetup } from "@hub/web-kit/alerts/node";
import { privateData } from "@hub/web-kit/alone/private";
import { copiesRoutes } from "@hub/web-kit/copies/node";
import { devRoutes } from "@hub/web-kit/dev/node";
import { hubRoutes } from "@hub/web-kit/hub/node";
import { createPush } from "@hub/web-kit/push";
import { loadPushKeys, nodeSender } from "@hub/web-kit/push/node";
import { buildServer, portFrom, startServer } from "@hub/web-kit/server/node";
import { migrate, openSqlite, sqliteDb } from "@hub/web-kit/store/sqlite";
import { createUpdate } from "@hub/web-kit/update/node";
import { createApp } from "../app.ts";

// The app's folder: the nearest one up with a package.json, from src/node/ (the sources) or dist/ (the bundle).
function appRoot(from: string): string {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
    if (dirname(dir) === dir) return from;
  }
}

const REPO = appRoot(dirname(fileURLToPath(import.meta.url)));
// Not named after the placeholder in braces, which the kit replaces by the app's port, template literals included.
const listen = portFrom(process.argv.slice(2), process.env, { envVar: "{env_id}_PORT", fallback: {port}, name: "{id}" });
// The notifications' title: the app's name, from its web manifest.
function appName(): string {
  try {
    return String(JSON.parse(readFileSync(join(REPO, "web", "manifest.webmanifest"), "utf8")).name || "{id}");
  } catch {
    return "{id}";
  }
}
// The app's store: SQLite in data/ (out of git), its migrations applied at each start. The app's data is its owner's
// alone on a machine other people use too.
privateData(REPO);
// {env_id}_DB names another file: tests/pages.test.ts starts the app on a throwaway one.
const raw = openSqlite(process.env["{env_id}_DB"] || join(REPO, "data", "app.db"));
migrate(raw, join(REPO, "migrations"));
const db = sqliteDb(raw);
// The devkit's Backlog panel (ADR-032): GET /api/hub/dev, the brain's reads for this app's project, on
// 127.0.0.1 only, never a write. Its project is the manifest's dev.project.
const routes = createApp();
routes.route("/", devRoutes({ project: "{id}", root: REPO }));
// The status chip's switch « Laisser allumée » (ADR-2026-12-16-keep-on-switch): /api/hub/keep, on this PC only,
// through hub.ps1 keep. Not available when the hub did not start the app.
routes.route("/", hubRoutes({ app: "{id}" }));
// A version that is out, said in the page and taken on a click made on this PC (ADR-2026-12-26-kit-update-notice):
// /api/app/update. Nothing while the hub starts the app: its updates are the hub's.
const update = createUpdate({ root: REPO, port: listen });
routes.route("/", update.routes);
// Where the last copy of the data is, for the page to say: GET /api/app/copies, on this PC only.
routes.route("/", copiesRoutes({ root: REPO, port: listen }));
// Web Push (ADR-038): the page subscribes with push.json's public key; the server sends once the private
// key is in the brain's secrets store and push.json names a contact (install.ps1's step push, then its subject).
const keys = loadPushKeys(REPO);
const push = createPush({
  db,
  publicKey: keys.publicKey,
  send: keys.state === "ready" ? nodeSender(keys.vapid) : null,
  ...(keys.state === "ready" ? {} : { offReason: keys.why }),
  testMessage: { title: appName(), body: "Les notifications arrivent sur cet appareil.", url: "/", tag: "push-test" },
});
routes.route("/", push.routes);
// The other ways to tell someone (ADR-2026-12-25-kit-alerts-and-ai-choice): ntfy, Telegram, a mail, each asked for
// by the person and proven before anything is sent. The owner sets Telegram and the mailbox in the page, on this PC only.
// The app's own job calls alerts.tell(user, { title, body, url }): these ways and the browser's notifications at once.
// Take these lines out, or pass ways: {}, for an app that tells nobody anything.
const about = { id: "{id}", name: appName() };
const { ways, notes } = loadWays({ app: about });
const alerts = createAlerts({ db, app: about, ways, push });
routes.route("/", alerts.routes);
routes.route("/", waysSetup({ app: about, ways }));
const server = buildServer({
  routes,
  port: listen,
  webRoot: join(REPO, "web"),
  mounts: [
    { prefix: "/devkit", dir: join(REPO, "devkit") },
    { prefix: "/ui", dir: join(REPO, "ui") },
    { prefix: "/kit", dir: join(REPO, "vendor", "hub-web-kit", "src", "client") },
  ],
});
startServer({ fetch: server.fetch, port: listen }, () => {
  console.log(`{id}: http://127.0.0.1:${listen}/`);
  update.start();
  for (const note of notes) console.log(`{id}: ${note}`);
  console.log(`{id}: push ${keys.state === "ready" ? "on" : `off (${keys.why})`}`);
});
