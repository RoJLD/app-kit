// {name}'s routes, on any host (the Node server here, a Workers entry later): its API under /api/. The hub's health
// check reads GET /api/health (the manifest's server.health, ADR-022). Add the app's routes here.
import { Hono } from "hono";
import { health } from "./health.ts";

export function createApp(): Hono {
  const app = new Hono();
  app.get("/api/health", (c) => c.json(health()));
  // The page's first read, to replace with the app's own. The page keeps the last answer on the device (/kit/reads.js):
  // an answer with someone's private data says so with `Cache-Control: no-store`, and is not kept.
  app.get("/api/hello", (c) => c.json({ text: "Bonjour" }));
  return app;
}
