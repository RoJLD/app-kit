// The kit's alerts piece (ADR-2026-12-25-kit-alerts-and-ai-choice): the store's table, the server's routes and the
// page's panel.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALERTS_MIGRATION } from "@hub/web-kit/alerts";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8").replace(/\r\n/g, "\n");
// What a migration does, its comments left out: one that went out is never changed, not even for a word the kit says otherwise.
const statements = (sql: string) => sql.replace(/^--.*\n/gm, "");
// An app with a page of its own (a prototype's, or an installed kit's): the panel is its page's choice.
const ownPage = !read("web/index.html").includes('id="alerts"');

describe("the alerts piece's files", () => {
  it("migrates the kit's table of ways", () => {
    expect(statements(read("migrations/0002_alerts.sql"))).toBe(statements(ALERTS_MIGRATION));
  });

  it("mounts the people's ways and the owner's setting", () => {
    expect(read("src/node/server.ts")).toMatch(/routes\.route\("\/", alerts\.routes\)/);
    expect(read("src/node/server.ts")).toMatch(/routes\.route\("\/", waysSetup\(/);
  });

  it.skipIf(ownPage)("shows them in the page", () => {
    expect(read("web/app.js")).toMatch(/import\("\/kit\/alerts\.js"\)/);
    expect(read("web/index.html")).toMatch(/<section id="alerts" [^>]*hidden>/);
    expect(read("web/sw.js")).toContain('"/kit/panel.js"');
  });
});
