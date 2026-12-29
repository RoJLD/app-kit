// A page read at a phone's width by the app's own tests (src/testing/phone.ts, through probeApp), on an invented app that
// keeps nothing. Without a browser on the machine the tests are skipped.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findBrowser, probeApp, type AppProbe } from "../src/testing/pages.ts";

const made: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';
const LONG = "A garden asks for water in the morning, and for a little shade when the summer is at its highest.";
/** The lines of an app whose only page has this body. */
function read(body: string, app: Partial<AppProbe> = { phone: true }, head = VIEWPORT): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), "garden-phone-"));
  made.push(root);
  mkdirSync(join(root, "src", "node"), { recursive: true });
  writeFileSync(join(root, "package.json"), '{ "type": "module" }');
  const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">${head}<title>Garden</title><style>body { margin: 0 } button { min-height: 44px }</style></head><body>${body}</body></html>`;
  writeFileSync(join(root, "src", "node", "server.ts"), `import { createServer } from "node:http";
createServer((_q, s) => { s.writeHead(200, { "content-type": "text/html" }); s.end(${JSON.stringify(page)}); }).listen(Number(process.argv.at(-1)), "127.0.0.1");`);
  return probeApp({ root, stateless: true, ...app });
}
const live = it.skipIf(!findBrowser());

describe("a page on a phone", () => {
  live("has nothing to say when its text has room, its wide parts scroll in their box and its controls are for a finger", async () => {
    expect(await read(`<main><h1>Garden</h1><p>${LONG} <a href="#more">More</a></p>
<div style="overflow-x:auto"><table style="width:900px"><tr><td>Fern<td><button>Water</button></table></div>
<p><label style="display:block;padding:12px"><input type="checkbox"> Watered today</label></p>
<div role="switch" tabindex="0" style="width:44px;height:26px" aria-label="Night"></div>
<div style="overflow:hidden"><div style="width:600px;height:20px;background:#ddd"></div></div>
<aside style="position:fixed;left:100%;top:0;width:300px">A drawer, closed</aside></main>`)).toEqual([]);
  }, 300_000);

  live("leaves alone a halo past the edge, and not a text there that no finger reaches either", async () => {
    const fixed = (words: string) => `<p>Garden</p><div class="halo" style="position:fixed;right:-200px;top:0;width:500px;height:300px;pointer-events:none">${words}</div>`;
    expect(await read(fixed(""))).toEqual([]);
    expect(await read(fixed("Saved"))).toEqual(["/, at 390 px: div.halo « Saved » goes 200 px past the edge"]);
  }, 300_000);

  live("names a sentence squeezed beside a side bar, what goes past the edge, and what is small for a finger", async () => {
    const lines = await read(`<div style="display:flex"><nav style="flex:none;width:290px"><a href="#a" style="display:block;padding:14px">Home</a></nav><p id="text" style="width:90px;flex:none">${LONG}</p></div>
<div class="map" style="width:500px;height:20px"><i style="display:block;width:500px">map</i></div>
<button style="min-height:0;height:20px;width:120px;padding:0">Thin</button><button aria-label="Close" style="min-height:0;width:30px;height:30px;padding:0">x</button>
<div style="overflow:hidden;width:200px"><button style="margin-left:300px;width:120px">Cut</button></div>`);
    const at = "/, at 390 px: ";
    expect(lines).toEqual([
      expect.stringMatching(/^\/, at 390 px: the page scrolls sideways, 11\d px$/),
      expect.stringMatching(/^\/, at 390 px: p « A garden .*» has 90 px of the 390 for a whole sentence$/),
      `${at}div.map « map » goes 110 px past the edge`,
      `${at}button « Cut » goes 30 px past the edge`,
      `${at}button « Thin » is 120 x 20 px, small for a finger`,
      `${at}button « Close » is 30 x 30 px, small for a finger`,
    ]);
  }, 300_000);

  live("says a page with no viewport tag, and a menu whose entries a sideways scroll hides", async () => {
    expect(await read("<p>Garden</p>", { phone: true }, "")).toEqual([expect.stringContaining('no <meta name="viewport"')]);
    const nav = ["Plants", "Seeds", "Tools", "Months"].map((n) => `<button style="flex:none;width:140px">${n}</button>`).join("");
    expect(await read(`<nav style="display:flex;overflow-x:auto">${nav}</nav>`)).toEqual(["Tools", "Months"].map((n) => `/, at 390 px: the menu hides « ${n} »`));
  }, 300_000);

  live("warns without failing by default, and is not read when told so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const small = '<button style="min-height:0;width:20px;height:20px;padding:0" aria-label="Close">x</button>';
    expect(await read(small, {})).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toMatch(/a warning; phone: true[^]*button « Close » is 20 x 20 px/);
    expect(await read(small, { phone: false })).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  }, 300_000);

  live("says a state that cannot be reached on a phone", async () => {
    const page = "<style>@media (max-width: 600px) { .open { display: none } }</style><button class=\"open\">Open</button>";
    expect(await read(page, { phone: true, pages: [{ url: "/", label: "card", steps: [{ click: ".open" }] }] })).toEqual([expect.stringMatching(/^card, at 390 px: not read: .*no element \.open shown/)]);
  }, 300_000);
});
