// The records as one classic script (scripts/page-bundle.mjs): they run without modules, and the one for a page that keeps
// its data in this browser alone holds no call to an artifact's database.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { expect, it, vi } from "vitest";
import { bundle, BUNDLES, localDevkit } from "../scripts/page-bundle.mjs";

// Real files, SQLite and esbuild: a loaded Windows PC took more than the five seconds of a test.
vi.setConfig({ testTimeout: 30_000 });

for (const [file, places] of [["records.global.js", ["artifactPlace", "localPlace", "memoryPlace", "serverPlace"]], ["records.local.global.js", ["localPlace", "memoryPlace"]]] as const) {
  it(`${file} gives its places, and works`, async () => {
    const text: string = await bundle(file);
    const page: any = vm.createContext({ crypto, TextEncoder, queueMicrotask, setTimeout, clearTimeout, console });
    vm.runInContext(text, page);
    expect(Object.keys(page.HubRecords).filter((k) => k.endsWith("Place")).sort()).toEqual([...places]);
    const r = page.HubRecords.createRecords({ lists: ["t"], places: [page.HubRecords.memoryPlace()] });
    await r.ready;
    r.put("t", { id: "a" }, { label: "x" });
    expect(r.undo()).toMatchObject({ label: "x" });
    expect(/\buse\(|claude|onSnapshot|fetch\(/.test(text)).toBe(file === "records.global.js");
  });
}

it("the bundles an app serves are what their sources give: node scripts/page-bundle.mjs --kit writes them again", async () => {
  for (const file of Object.keys(BUNDLES) as (keyof typeof BUNDLES)[]) {
    const served = readFileSync(new URL(`../src/client/${file}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
    expect(served === (await bundle(file, { served: true })), `${file} is out of date`).toBe(true);
  }
});

it("files.global.js gives an artifact its files", async () => {
  const page: any = vm.createContext({ setTimeout, clearTimeout });
  vm.runInContext(await bundle("files.global.js"), page);
  const files = page.HubFiles.createFiles({ places: [page.HubFiles.artifactFiles({ claude: { use: async () => ({ upload: async () => ({ id: "a", contentType: "image/png", sizeBytes: 1 }) }) } })] });
  expect(await files.ready).toBe(true);
  expect(await files.add({ type: "image/png", name: "x.png" })).toMatchObject({ id: "a", name: "x.png" });
  await expect(page.HubFiles.smallPicture({ name: "x.heic" }, { window: { createImageBitmap: async () => { throw new TypeError(); } } })).rejects.toMatchObject({ code: "unread" });
});

it("the devkit for such a page calls no database, and still parses", () => {
  const text: string = localDevkit();
  expect(text).not.toMatch(/claude\.use\(|\.use !==/);
  expect(() => new vm.Script(text)).not.toThrow();
});
