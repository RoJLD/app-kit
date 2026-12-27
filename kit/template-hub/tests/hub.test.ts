// What makes this app a hub (the kit's README, « The hub template »): its bar opens the menu of hubs, and its server gives
// the list to its own page alone.
import { readFileSync } from "node:fs";
import { switchRoutes } from "@hub/web-kit/hub/switch";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

describe("the hub", () => {
  it("opens the menu of hubs from its name, as itself", () => {
    expect(read("web/index.html")).toMatch(/<button id="hub" type="button" aria-label="[^"]+, changer de hub">/);
    expect(read("web/app.js")).toContain('hubMenu(byId("hub"), { current: "{id}" })');
    expect(read("src/node/serve.ts")).toContain('routes.route("/", switchRoutes({ env }));');
    expect(read("src/node/serve.ts")).toContain('routes.route("/", cardRoutes({\n    id: "{id}",');
  });

  it("says that the hub did not start it, and refuses another site's page", async () => {
    const routes = switchRoutes({ env: {} });
    const ask = (headers: Record<string, string>) => routes.request("http://127.0.0.1:{port}/api/hub/hubs", { headers: { host: "127.0.0.1:{port}", ...headers } });
    expect((await ask({})).status).toBe(503);
    expect((await ask({ "sec-fetch-site": "cross-site" })).status).toBe(403);
  });
});
