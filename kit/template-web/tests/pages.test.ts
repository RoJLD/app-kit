// A click never empties what someone is typing: the app is started on a throwaway store, given its examples, and its pages
// are tried in this machine's own browser (@hub/web-kit/testing/pages): every field filled, every button clicked. Add the
// app's examples, two at least of each thing a list shows, and the states a click opens (a card, a form) as pages of
// their own. Skipped where there is no Chrome, Chromium or Edge.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { findBrowser, probeApp, type Example, type PageSpec } from "@hub/web-kit/testing/pages";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXAMPLES: Example[] = []; // { path: "/api/plants", body: { name: "Fern" } }
const PAGES: (string | PageSpec)[] = ["/"]; // { url: "/", label: "card", scope: "#dlg", steps: [{ click: ".tile" }] }

// phone: each page also fits a phone: nothing past the edge, no text squeezed, controls large enough for a finger.
it.skipIf(!findBrowser())("a click never empties what is being typed, and each page fits a phone", async () => {
  expect(await probeApp({ root, env: { "{env_id}_DB": "{tmp}/app.db" }, examples: EXAMPLES, pages: PAGES, phone: true })).toEqual([]);
}, 300_000);
