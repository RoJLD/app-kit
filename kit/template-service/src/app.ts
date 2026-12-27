// {name}'s routes: what the other components call, under /api/. The hub's health check reads GET /api/health (the
// manifest's server.health, ADR-022). Add the service's routes here, each with its test in tests/app.test.ts.
import { Hono } from "hono";
import { health } from "./health.ts";

export function createApp(): Hono {
  const app = new Hono();
  app.get("/api/health", (c) => c.json(health()));
  return app;
}
