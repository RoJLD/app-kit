// {name} on invented data: no hub running, no program run, nothing kept on disk.
//
//   pnpm demo [--port <n>]     then open the address it prints
import { pathToFileURL } from "node:url";
import { createHubReads, type HubRead } from "@hub/web-kit/hub/reads";
import { portFrom, startServer } from "@hub/web-kit/server/node";
import type { Hono } from "hono";
import { hubServer } from "../src/node/serve.ts";
import { reads } from "../src/reads.ts";
import { INVENTED } from "../tests/fixtures/invented.ts";

/** The hub's own reads, each given an invented document instead of running its program. */
export const inventedReads = (slowMs = 0): Record<string, HubRead> =>
  Object.fromEntries(Object.entries(reads()).map(([name, read]) => [name, { ...read, run: async () => {
    await new Promise((done) => setTimeout(done, slowMs));
    return INVENTED[name];
  } }]));

export const demoServer = (port: number, slowMs = 800): Hono => hubServer({ reads: createHubReads({ reads: inventedReads(slowMs) }), port, env: {} });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const listen = portFrom(process.argv.slice(2), process.env, { envVar: "{env_id}_DEMO_PORT", fallback: {port} + 1, name: "demo" });
  startServer({ fetch: demoServer(listen).fetch, port: listen }, () => console.log(`demo, invented data: http://127.0.0.1:${listen}/`));
}
