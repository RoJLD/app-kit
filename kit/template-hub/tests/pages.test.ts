// A click never empties what someone is typing: the hub's own pages are tried in this machine's own browser
// (@hub/web-kit/testing/pages), every field filled, every button clicked. A hub keeps no store: its demo is started
// (tools/demo.ts), its reads answered beforehand (DEMO_READY), so the clicks meet the invented documents of
// tests/fixtures/invented.ts and no program is run. Add the states a click opens (a card, a form) as pages of their own.
// Skipped where there is no Chrome, Chromium or Edge. Stop the hub first when it runs from this folder: what it keeps in
// data/ meanwhile would be taken for a click's doing.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { DEMO_READY } from "@hub/web-kit/hub/demo";
import { findBrowser, probeApp, type PageSpec } from "@hub/web-kit/testing/pages";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGES: (string | PageSpec)[] = ["/"]; // { url: "/", label: "card", scope: "#dlg", steps: [{ click: ".tile" }] }

// phone: each page also fits a phone: nothing past the edge, no text squeezed, controls large enough for a finger.
it.skipIf(!findBrowser())("a click never empties what is being typed, and each page fits a phone", async () => {
  expect(await probeApp({ root, entry: "tools/demo.ts", stateless: true, env: { [DEMO_READY]: "1" }, pages: PAGES, phone: true, totalMs: 280_000 })).toEqual([]);
}, 480_000);
