// {name} on this PC: the kit's Node server (@hub/web-kit, ADR-017) on 127.0.0.1, its routes and nothing else. A service
// has no page, so it serves no folder (ADR-2026-12-25-service-factory). The hub starts its bundle (`pnpm
// build` writes dist/server.js; `hub.ps1 launch {id}`, its manifest's launcher) with --port; `pnpm start` runs these
// sources alone, through tsx.
import { buildServer, portFrom, startServer } from "@hub/web-kit/server/node";
import { createApp } from "../app.ts";

// Not named after the placeholder in braces, which the kit replaces by the service's port, template literals included.
const listen = portFrom(process.argv.slice(2), process.env, { envVar: "{env_id}_PORT", fallback: {port}, name: "{id}" });
const server = buildServer({ routes: createApp(), port: listen });
startServer({ fetch: server.fetch, port: listen }, () => console.log(`{id}: http://127.0.0.1:${listen}/`));
