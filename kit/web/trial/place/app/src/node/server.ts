// The notebook on this computer, or on a server: 127.0.0.1 only.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { privateData } from "@hub/web-kit/alone/private";
import { buildServer, portFrom, startServer } from "@hub/web-kit/server/node";
import { migrate, openSqlite, sqliteDb } from "@hub/web-kit/store/sqlite";
import { createCarnet } from "../app.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."); // from dist/
const port = portFrom(process.argv.slice(2), process.env, { envVar: "CARNET_ESSAI_PORT", fallback: 8799, name: "carnet-essai" });
privateData(ROOT);
const raw = openSqlite(join(ROOT, "data", "app.db"));
migrate(raw, join(ROOT, "migrations"));
const { app, opening } = createCarnet({ db: sqliteDb(raw), port });
const server = buildServer({ routes: app, port, webRoot: join(ROOT, "web"), mounts: [{ prefix: "/kit", dir: join(ROOT, "vendor", "hub-web-kit", "src", "client") }], admit: opening.admit });
startServer({ fetch: server.fetch, port }, () => console.log(`carnet-essai: http://127.0.0.1:${port}/`));
