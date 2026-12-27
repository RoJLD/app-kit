// {name}'s server around its reads: the page, the kit's UI layer under /ui and its page modules under /kit, the menu of
// hubs, the switch « Laisser allumée » and the hub's card, on 127.0.0.1 alone. server.ts gives it the real reads, the
// demo invented ones.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cardRoutes } from "@hub/web-kit/hub/card";
import { hubRoutes } from "@hub/web-kit/hub/node";
import type { HubReads } from "@hub/web-kit/hub/reads";
import { switchRoutes } from "@hub/web-kit/hub/switch";
import { buildServer } from "@hub/web-kit/server/node";
import type { Hono } from "hono";
import { createApp } from "../app.ts";

/** The app's folder: the nearest one up with a package.json, from src/node/ (the sources) or dist/ (the bundle). */
export function appRoot(from: string = dirname(fileURLToPath(import.meta.url))): string {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
    if (dirname(dir) === dir) return from;
  }
}

export interface ServeOptions {
  reads: HubReads;
  port: number;
  root?: string;
  env?: Record<string, string | undefined>;
}

export function hubServer({ reads, port, root = appRoot(), env = process.env }: ServeOptions): Hono {
  const own = (file: string): Record<string, unknown> => JSON.parse(readFileSync(join(root, file), "utf8")) as Record<string, unknown>;
  const routes = createApp(reads);
  // The status chip's switch « Laisser allumée »: /api/hub/keep, on this PC only.
  routes.route("/", hubRoutes({ app: "{id}", env }));
  // The menu of hubs and the way back to Hub d'apps: /api/hub/hubs and /api/hub/open, on this PC only.
  routes.route("/", switchRoutes({ env }));
  // The hub's card, /api/hub/card, which the menu of the other hubs reads. What waits for its owner here is `waiting`,
  // to add once the hub knows it. `search`: whether its page has one.
  routes.route("/", cardRoutes({
    id: "{id}",
    label: "{name}",
    version: String(own("package.json").version),
    kitVersion: String(own("kit.json").kit_version),
    now: () => ({ state: reads.state() }),
  }));
  return buildServer({
    routes,
    port,
    webRoot: join(root, "web"),
    mounts: [
      { prefix: "/ui", dir: join(root, "ui") },
      { prefix: "/kit", dir: join(root, "vendor", "hub-web-kit", "src", "client") },
    ],
  });
}
