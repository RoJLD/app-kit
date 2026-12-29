// Who {name} is, for the common server (@hub/web-kit/hub/serve): its page, its reads, its card and the menu of hubs come
// from there. Here, its own routes. `search: true` once its page has one, `waiting` once it knows what waits for its owner.
import { appRoot, type HubAbout } from "@hub/web-kit/hub/serve";
import { Hono } from "hono";
import { health } from "./health.ts";

/** Its health, which the hub's health check reads (the manifest's server.health), then any route of its own. */
export function createApp(): Hono {
  const app = new Hono();
  app.get("/api/health", (c) => c.json(health()));
  return app;
}

export const hub: HubAbout = { id: "{id}", label: "{name}", root: appRoot(import.meta.url), routes: createApp() };
