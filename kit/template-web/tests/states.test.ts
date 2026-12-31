// The kit's buttons and fields in this app's colours (web/look.css), by day and by night: at rest, under the pointer, reached
// by the keyboard, held down and turned off (@hub/web-kit/testing/states). A line names the palette, the control, its state
// and what is too pale. Skipped where there is no Chrome, Chromium or Edge, and in an app that declined the
// kit's libraries (`ui/vendor/` in kit.json's `declined`): one of them does the reading. An app without web/look.css wears the
// kit's own colours: they are read alone.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { findBrowser, statesFaults } from "@hub/web-kit/testing/states";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const look = join(root, "web", "look.css");
const axe = existsSync(join(root, "ui", "vendor", "axe-core", "axe.js"));

it.skipIf(!axe || !findBrowser())("every button and field can be read in each of its states, in this app's colours", async () => {
  expect(await statesFaults({ ui: join(root, "ui"), ...(existsSync(look) ? { look } : {}) })).toEqual([]);
}, 300_000);
