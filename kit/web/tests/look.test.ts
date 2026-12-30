// src/look/look.mjs: colours that can be read whatever the one given, an app dressed once, and a hand's work never replaced.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { contrast, dress, drawnFrom, hexOf, KIT_ACCENT, lookOf, LookRefused, main, oklch, wears } from "../src/look/look.mjs";

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });
/** The template's page, for an app of this id. */
function appOf(id = "potager"): string {
  const root = mkdtempSync(join(tmpdir(), "look app-"));
  made.push(root);
  cpSync(fileURLToPath(new URL("../../template-web/web", import.meta.url)), join(root, "web"), { recursive: true });
  const list = join(root, "web/look.json");
  writeFileSync(list, readFileSync(list, "utf8").replaceAll("{id}", id).replaceAll("{name}", "Potager"));
  return root;
}
const read = (root: string, file: string) => readFileSync(join(root, "web", file), "utf8");
const run = (...args: string[]) => { const said: string[] = []; return { code: main(args, (l) => said.push(l)), said: said.join("\n") }; };

it("the kit's accent named here is the one of its tokens", () => {
  const tokens = readFileSync(fileURLToPath(new URL("../../template/ui/tokens.css", import.meta.url)), "utf8");
  expect(tokens).toContain(`--ui-accent: light-dark(${KIT_ACCENT.join(", ")})`);
});

it("a colour goes to OKLCH and back", () => {
  for (const hex of ["#b4532a", "#1b64be", "#0b0b0b", "#ffffff", "#00b894"]) expect(hexOf(...oklch(hex))).toBe(hex);
  expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
});

it("every text can be read, by day and by night, from any hue, pale or dark", () => {
  const faults: string[] = [];
  for (let h = 0; h < 360; h += 10) for (const [L, C] of [[0.3, 0.08], [0.52, 0.13], [0.7, 0.2], [0.92, 0.05]] as const) {
    const colour = hexOf(L, C, h);
    if (oklch(colour)[1] < 0.03) continue;
    const look = lookOf(colour);
    for (const [text, under, least] of [
      ["ink", "bg", 7], ["ink", "panel", 7], ["mute", "bg", 4.5], ["mute", "panel", 4.5], ["accent", "bg", 4.5], ["accent", "panel", 4.5],
      ["on-accent", "accent", 4.5], ["on-bar", "bar", 4.5], ["on-bar", "bar-deep", 4.5], ["rule", "bg", 3], ["rule", "panel", 3],
    ] as const) for (const i of [0, 1] as const) {
      const got = contrast(look[`--ui-${text}`]![i], look[`--ui-${under}`]![i]);
      if (got < least) faults.push(`${colour} ${text} on ${under}, ${i ? "night" : "day"}: ${got.toFixed(2)}`);
    }
  }
  expect(faults).toEqual([]);
});

it("the accent by day is the colour given, when it can be read", () => {
  expect(lookOf("#b4532a")["--ui-accent"]![0]).toBe("#b4532a");
});

it("an id always draws the same colour, never the kit's blue nor a violet", () => {
  expect(drawnFrom("potager")).toBe(drawnFrom("potager"));
  const drawn = ["potager", "garage", "lecture", "journal", "recettes", "voyages", "photos", "atelier", "musique", "budget"].map(drawnFrom);
  expect(new Set(drawn).size).toBeGreaterThan(4);
  for (const colour of drawn) { const hue = oklch(colour)[2]; expect(hue > 225 && hue < 345, colour).toBe(false); }
});

it("a new app is dressed once: its page, its browser's bar and its manifest", () => {
  const root = appOf();
  expect(wears(read(root, "look.css"))).toEqual({ own: false, ground: false, drawn: false });
  expect(dress(root, { auto: true }).written).toHaveLength(5);
  const css = read(root, "look.css"), bar = JSON.parse(read(root, "manifest.webmanifest")).theme_color;
  expect(wears(css)).toEqual({ own: true, ground: true, drawn: true });
  for (const page of ["index.html", "offline.html"]) expect(read(root, page)).toContain(`<meta name="theme-color" content="${bar}">`);
  expect(JSON.parse(read(root, "look.json"))).toMatchObject({ kind: "hubui.look/v1", id: "potager", palettes: [{ id: "base" }] });
  expect(dress(root, { auto: true })).toEqual({ colour: null, written: [] });
  expect(read(root, "look.css")).toBe(css);
});

it("a colour given replaces the drawn one, and another later; what a hand wrote stays", () => {
  const root = appOf();
  dress(root, { auto: true });
  expect(run(root, "--colour", "#B4532A").code).toBe(0);
  expect(wears(read(root, "look.css"))).toEqual({ own: true, ground: true, drawn: false });
  expect(run(root, "--colour", "#2a7f62").code).toBe(0);
  const mine = ":root { --ui-accent: #123456; }";
  writeFileSync(join(root, "web/look.css"), mine);
  expect(run(root, "--colour", "#b4532a")).toEqual({ code: 2, said: expect.stringContaining("--replace") });
  expect(dress(root, { auto: true }).written).toEqual([]);
  expect(read(root, "look.css")).toBe(mine);
  expect(run(root, "--colour", "#b4532a", "--replace").code).toBe(0);
});

it("several palettes are not brought down to one without a word", () => {
  const root = appOf();
  dress(root, { auto: true });
  writeFileSync(join(root, "web/look.json"), JSON.stringify({ v: 1, kind: "hubui.look/v1", id: "potager", name: "Potager", palettes: [{ id: "base", name: "Base" }, { id: "nuit", name: "Nuit" }] }));
  expect(() => dress(root, { colour: "#b4532a" })).toThrow(LookRefused);
});

it("the command says what the app wears, and refuses what is no colour", () => {
  const root = appOf();
  expect(run(root)).toEqual({ code: 0, said: expect.stringContaining("le bleu et le gris du kit") });
  for (const bad of [["--colour", "rouge"], ["--colour", "#888888"], ["--colour"], ["--auto", "--colour", "#b4532a"], ["--x"]]) expect(run(root, ...bad).code, bad.join(" ")).toBe(2);
  expect(run(join(root, "web"), "--auto")).toEqual({ code: 2, said: expect.stringContaining("look.css") });
});
