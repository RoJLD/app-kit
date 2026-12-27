// {name}'s routes, on any host: its health, which the hub's health check reads (the manifest's server.health), and its
// reads (@hub/web-kit/hub/reads). What it reads is src/reads.ts.
import { createHubReads, hubReadRoutes, type HubReads } from "@hub/web-kit/hub/reads";
import { Hono } from "hono";
import { health } from "./health.ts";

export function createApp(reads: HubReads = createHubReads({ reads: {} })): Hono {
  const app = new Hono();
  app.get("/api/health", (c) => c.json(health()));
  app.route("/", hubReadRoutes(reads));
  return app;
}
