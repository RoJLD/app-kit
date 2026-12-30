// The page whose content fills the window (template/ui/stage.css, stage.js, look.js' follow), played in this machine's own
// browser on the garden of docs/plein-ecran. Skipped where there is no Chrome, Chromium or Edge, and where that garden
// is not there: it is this repository's own page, which a hub taking the kit does not have.
import { existsSync } from "node:fs";
import type { Server } from "node:http";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findBrowser, launch, serve, type Cdp } from "../src/testing/browser.ts";

const dir = (path: string) => fileURLToPath(new URL(path, import.meta.url));
/** The garden is this repository's own page, under its docs: a hub that takes the kit has `kit/` and not it. */
const GARDEN = dir("../../../docs/plein-ecran");
let cdp: Cdp, server: Server, origin: string;

/** The garden at this size, in a browser that remembers nothing; answers what a script gives back there. */
async function open(width: number, height: number, dark = false) {
  const { browserContextId } = await cdp.send("Target.createBrowserContext");
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 }, sessionId);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }, { name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await cdp.send("Page.enable", {}, sessionId);
  const loaded = cdp.once("Page.loadEventFired", sessionId, 20_000);
  await cdp.send("Page.navigate", { url: `${origin}/` }, sessionId);
  await loaded;
  return async <T>(body: string): Promise<T> => {
    const wait = "const $ = (s) => document.querySelector(s), wait = () => new Promise((r) => setTimeout(r, 120));";
    const r = await cdp.send("Runtime.evaluate", { expression: `(async () => { ${wait} await wait(); ${body} })()`, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value as T;
  };
}

describe.skipIf(!findBrowser() || !existsSync(GARDEN))("a page whose content fills the window", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    ({ server, origin } = await serve([{ prefix: "/", dir: GARDEN }, { prefix: "/ui", dir: dir("../../template/ui") }, { prefix: "/devkit", dir: dir("../../template/devkit") }]));
    cdp = await launch(findBrowser()!);
  }, 60_000);
  afterAll(async () => { await cdp?.close(); server?.close(); });

  const BOXES = `const box = (s) => { const b = $(s).getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
    const meet = (p, q) => p.l < q.r && q.l < p.r && p.t < q.b && q.t < p.b;`;

  it("on a wide screen the content goes edge to edge, and nothing that floats covers another", async () => {
    for (const [w, h] of [[1440, 900], [1100, 700], [900, 640]] as const) {
      const page = await open(w, h);
      expect(await page(`${BOXES} const v = box(".ui-stage-view"), all = [".ui-stage-plate", ".ui-stage-dock > *", ".ui-stage-sheet", ".ui-status"].map(box);
        return { v, sideways: document.documentElement.scrollWidth - innerWidth, down: document.documentElement.scrollHeight - innerHeight, hits: all.flatMap((p, i) => all.slice(i + 1).filter((q) => meet(p, q))).length };`),
      `${w} x ${h}`).toEqual({ v: { l: 0, t: 0, r: w, b: h }, sideways: 0, down: 0, hits: 0 });
    }
  });

  it("on a phone the sheet comes under the content, and nothing passes the edge", async () => {
    const page = await open(390, 844);
    expect(await page(`${BOXES} const v = box(".ui-stage-view"), s = box(".ui-stage-sheet"), d = box(".ui-stage-dock > *");
      return [document.documentElement.scrollWidth <= innerWidth, v.r - v.l === innerWidth, s.t > v.t + 300, s.r - s.l === innerWidth, d.b <= s.t, meet(d, box(".ui-stage-plate"))];`)).toEqual([true, true, true, true, true, false]);
  });

  it("tells what is left to see of the content", async () => {
    const wide = await open(1280, 800), phone = await open(390, 844);
    const room = "return hubui.stage().room();";
    expect(await wide(room)).toMatchObject({ left: 0, right: 388 });
    expect(await phone(room)).toMatchObject({ left: 0, right: 0 });
    for (const at of [wide, phone]) { const r = await at<{ top: number; bottom: number }>(room); expect(r.top).toBeGreaterThan(40); expect(r.bottom).toBeGreaterThan(40); }
  });

  it("a part is one touch away, the one being read is marked, and a hidden one leaves the list", async () => {
    for (const [w, h] of [[1280, 420], [390, 500]] as const) {
      const page = await open(w, h);
      const now = `[...document.querySelectorAll('.ui-parts [aria-current]')].map((a) => a.getAttribute("href")).join()`;
      expect(await page(`return ${now};`)).toBe("#t-beds");
      expect(await page(`$('.ui-parts a[href="#t-todo"]').click(); await wait(); const t = $("#t-todo").getBoundingClientRect(); return [${now}, document.activeElement.id, t.top >= $(".ui-parts").getBoundingClientRect().bottom, t.bottom < innerHeight];`)).toEqual(["#t-todo", "t-todo", true, true]);
      expect(await page(`$('.ui-parts a[href="#t-look"]').click(); await wait(); return ${now};`)).toBe("#t-look");
      expect(await page(`$("#t-todo").closest("section").hidden = true; await wait(); return [...document.querySelectorAll(".ui-parts a")].map((a) => a.hidden);`)).toEqual([false, true, false]);
    }
  });

  it("the colours follow the content until the reader chooses, and again once they give the choice back", async () => {
    const page = await open(1280, 800);
    const worn = "document.documentElement.dataset.palette";
    const season = (s: string) => `$('[data-season="${s}"]').click(); await wait();`;
    expect(await page(`return ${worn};`)).toBe("printemps");
    expect(await page(`${season("automne")} return [${worn}, $("#look [aria-pressed=true]").textContent];`)).toEqual(["automne", "Selon le contenu"]);
    expect(await page(`hubui.look.setPalette("printemps"); await wait(); return [${worn}, $("#look [aria-pressed=true]").textContent];`)).toEqual(["printemps", "Printemps"]);
    expect(await page(`${season("printemps")} ${season("automne")} return ${worn};`)).toBe("printemps");
    expect(await page(`$("#look button").click(); await wait(); return ${worn};`)).toBe("automne");
    // One the app does not have, or that is no name: the first palette, or nothing changed.
    expect(await page(`return [hubui.look.follow("nowhere"), ${worn}, hubui.look.follow("Not a name"), hubui.look.follow(""), ${worn}];`)).toEqual([true, "printemps", false, true, "printemps"]);
  });

  it("a thing without a picture, or whose picture cannot be read, keeps its first letter", async () => {
    const page = await open(1280, 800);
    const dot = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
    expect(await page(`const p = [hubui.portrait("« école »"), hubui.portrait("Zoé", "data:image/png,none"), hubui.portrait("Ana", "${dot}")]; await wait();
      const before = p.map((e) => e.textContent + e.querySelectorAll("img").length); p[2].picture(null); return [before, p[2].textContent];`)).toEqual([["É0", "Z0", "1"], "A"]);
  });

  it("every text can be read, in both palettes, by day and by night (axe-core)", async () => {
    for (const dark of [false, true]) for (const season of ["printemps", "automne"]) {
      const page = await open(1280, 1100, dark);
      expect(await page(`$('[data-season="${season}"]').click(); const s = document.createElement("script"); s.src = "/ui/vendor/axe-core/axe.js"; const on = new Promise((r) => { s.onload = r; }); document.head.append(s); await on; await wait(); await wait();
        const r = await axe.run({ exclude: [[".hk-bar"]] }, { runOnly: ["wcag2a", "wcag2aa"] }); return r.violations.flatMap((v) => v.nodes.map((n) => v.id + " " + n.target));`), `${season} ${dark ? "night" : "day"}`).toEqual([]);
    }
  });
});
