// The kit's controls in every state (src/testing/states.ts): its own colours have no fault, and each kind of fault is named
// when a look brings it. Without a browser on the machine the tests that need one are skipped.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { findBrowser, palettes, statesFaults } from "../src/testing/states.ts";

const ui = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "template", "ui");
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
function folder(): string { const d = mkdtempSync(join(tmpdir(), "garden-states-")); made.push(d); return d; }
function look(css: string): string { const f = join(folder(), "look.css"); writeFileSync(f, css); return f; }
const live = it.skipIf(!findBrowser());

describe("the palettes of a look", () => {
  it("are read once each, in their order, comments left out", () => {
    expect(palettes(':root, [data-palette="leaf"] {} /* [data-palette="old"] */ [data-palette=clay] {} [data-palette="leaf"] a {}')).toEqual(["leaf", "clay"]);
    expect(palettes(":root { --ui-accent: red }")).toEqual([""]);
  });
});

describe("the kit's controls in every state", () => {
  live("have no fault in the kit's own colours", async () => {
    expect(await statesFaults({ ui })).toEqual([]);
  }, 300_000);

  live("say the look, the hour, the control and the state of a fault, the kit's colours untouched by the app's", async () => {
    const lines = await statesFaults({ ui, look: look(`:root, [data-palette="leaf"] { --ui-rule: light-dark(#dddddd, #6b6b6b); --ui-primary: light-dark(#1b64be, #777777); --ui-on-primary: light-dark(#ffffff, #666666); }
[data-palette="clay"] { --ui-rule: light-dark(#8c8c8c, #6b6b6b); --ui-primary: #1b64be; --ui-on-primary: #ffffff; --ui-accent: light-dark(#1b64be, #222222); --ui-on-accent: light-dark(#ffffff, #eeeeee); }`) });
    expect(lines.filter((l) => l.startsWith("the kit's colours"))).toEqual([]);
    expect(lines).toContainEqual(expect.stringMatching(/^leaf, by day: field at rest, its edge is 1\.\d\d to 1, for 3$/));
    expect(lines).toContainEqual(expect.stringMatching(/^leaf, by night: main button under the pointer, its text is 1\.\d+ to 1, for 4\.5 \(#666666 on #777777\)$/));
    expect(lines).toContainEqual(expect.stringMatching(/^clay, by night: button reached by the keyboard, its frame is 1\.\d\d to 1, for 3$/));
    expect(lines.filter((l) => l.startsWith("leaf, by night: field") || l.startsWith("clay, by day"))).toEqual([]);
  }, 300_000);

  live("say a control that does not change, no frame for the keyboard, and pale example words", async () => {
    const mine = folder();
    cpSync(ui, mine, { recursive: true });
    const base = readFileSync(join(ui, "base.css"), "utf8");
    writeFileSync(join(mine, "base.css"), base.split("\n").filter((l) => !/:active|:disabled/.test(l)).join("\n")
      + "\n:where(input)::placeholder { color: #aaaaaa; }\n:where(a:focus-visible) { outline: none; }\n");
    const day = (await statesFaults({ ui: mine })).filter((l) => l.startsWith("the kit's colours, by day: ")).map((l) => l.slice(27));
    expect(day).toContain("button held down, it looks as it does at rest");
    expect(day).toContain("field turned off, it looks as it does at rest");
    expect(day).toContain("link reached by the keyboard, no frame shows where the keyboard is");
    expect(day).toContainEqual(expect.stringMatching(/^field at rest, its example words are 2\.\d\d to 1, for 4\.5$/));
  }, 300_000);

  it("are never said good when nothing was read", async () => {
    await expect(statesFaults({ ui: folder(), browser: "unused" })).rejects.toThrow("tokens.css is not there");
    await expect(statesFaults({ ui, browser: "" })).rejects.toThrow("no Chrome, Chromium or Edge");
  });
});
