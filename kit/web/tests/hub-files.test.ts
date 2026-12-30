// A hub's documents in a folder of the machine (hub/files): one place read and never a mix, nothing found said to be a
// failure, no link followed, and no folder's path in what is said.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dataFile, dataFiles, type DataPlace } from "../src/hub/files.ts";
import type { ReadFailure } from "../src/hub/reads.ts";
import { tryLink } from "../src/testing.ts";

const dirs: string[] = [];
const folder = (files: Record<string, string> = {}): string => {
  const dir = mkdtempSync(join(tmpdir(), "hub-files-"));
  dirs.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const failed = (p: Promise<unknown>) => p.then(() => { throw new Error("it read something"); }, (e: ReadFailure) => ({ code: e.code, says: e.message }));
const PLACES: DataPlace[] = [{ setting: "GARDEN_DATA", file: "bread/steps.json" }, { setting: "HUB_ROOT", file: "steps/bread.json" }];
const KINDS: DataPlace[] = [{ setting: "GARDEN_DATA", file: "*/steps.json" }, { setting: "HUB_ROOT", file: "steps/*.json" }];

describe("one document", () => {
  it("is read in the first place whose setting is there", async () => {
    const data = folder({ "bread/steps.json": "\uFEFF{\"from\":\"data\"}" });
    const hub = folder({ "steps/bread.json": '{"from":"hub"}' });
    expect(await dataFile(PLACES, { env: { GARDEN_DATA: data, HUB_ROOT: hub } })()).toEqual({ from: "data" });
    expect(await dataFile(PLACES, { env: { GARDEN_DATA: " ", HUB_ROOT: hub } })()).toEqual({ from: "hub" });
  });

  it("is never looked for in the next place because it is missing in this one", async () => {
    const hub = folder({ "steps/bread.json": '{"from":"hub"}' });
    const data = folder();
    const said = await failed(dataFile(PLACES, { env: { GARDEN_DATA: data, HUB_ROOT: hub } })());
    expect(said).toEqual({ code: "unreadable", says: "bread/steps.json: ENOENT" });
  });

  it("says which failure it is, and never where the folder is", async () => {
    const bad = folder({ "bread/steps.json": "{" });
    expect(await failed(dataFile(PLACES, { env: { GARDEN_DATA: bad } })())).toEqual({ code: "unreadable", says: "bread/steps.json: not JSON" });
    expect(await failed(dataFile(PLACES, { env: { GARDEN_DATA: "data" } })())).toEqual({ code: "setting", says: "GARDEN_DATA is not a whole path" });
    expect((await failed(dataFile(PLACES, { env: {} })())).code).toBe("hub");
    expect((await failed(dataFile(PLACES.slice(0, 1), { env: {} })())).code).toBe("setting");
  });

  it("refuses a link below the folder, a file's or a folder's", async () => {
    const other = folder({ "steps.json": "{}" });
    const data = folder({ "real/x.json": "{}" });
    if (!tryLink(other, join(data, "bread"), "junction")) return;
    expect(await failed(dataFile(PLACES, { env: { GARDEN_DATA: data } })())).toEqual({ code: "unreadable", says: "bread/steps.json: a link" });
  });

  it("takes no path that leaves the folder, when the hub is written", () => {
    for (const file of ["../x.json", "/x.json", "a//x.json", "a/../x.json", "a\\x.json", "C:/x.json", "", "*.json"]) expect(() => dataFile([{ setting: "S", file }]), file).toThrow("not a document's path");
    for (const file of ["x.json", "*/*.json", "../*.json"]) expect(() => dataFiles([{ setting: "S", file }]), file).toThrow("not a document's path");
    expect(() => dataFile([])).toThrow("needs a place");
  });
});

describe("every document of a kind", () => {
  it("is read in the order of the ids, in one place or the other", async () => {
    const data = folder({ "wine/steps.json": "2", "bread/steps.json": "1", "bread/sheet.json": "9", "empty/other.json": "9", ".git/steps.json": "9", "note.txt": "" });
    const hub = folder({ "steps/wine.json": "2", "steps/bread.json": "1", "steps/README.md": "", "steps/Not An Id.json": "9" });
    const two = [{ id: "bread", doc: 1 }, { id: "wine", doc: 2 }];
    expect(await dataFiles(KINDS, { env: { GARDEN_DATA: data } })()).toEqual(two);
    expect(await dataFiles(KINDS, { env: { HUB_ROOT: hub } })()).toEqual(two);
  });

  it("fails when none is there, when the folder is not, and when one cannot be read", async () => {
    expect(await failed(dataFiles(KINDS, { env: { GARDEN_DATA: folder({ "x/y.json": "1" }) } })())).toEqual({ code: "unreadable", says: "*/steps.json: none there" });
    expect(await failed(dataFiles(KINDS, { env: { HUB_ROOT: folder() } })())).toEqual({ code: "unreadable", says: "steps/*.json: ENOENT" });
    expect(await failed(dataFiles(KINDS, { env: { GARDEN_DATA: folder({ "a/steps.json": "1", "b/steps.json": "{" }) } })())).toEqual({ code: "unreadable", says: "b/steps.json: not JSON" });
  });

  // (Windows says ENOENT here, as for a folder without one)
  it.skipIf(process.platform === "win32")("fails when what is there cannot be reached, never one less in silence", async () => {
    const data = folder({ "bread/now/steps.json": "1", "wine/now": "a file" });
    expect(await failed(dataFiles([{ setting: "GARDEN_DATA", file: "*/now/steps.json" }], { env: { GARDEN_DATA: data } })())).toEqual({ code: "unreadable", says: "wine/now/steps.json: ENOTDIR" });
  });

  it("fails on a link to nowhere inside one of them", async () => {
    const data = folder({ "bread/now/steps.json": "1", "wine/note.txt": "" });
    if (!tryLink(join(data, "gone"), join(data, "wine", "now"), "junction")) return;
    expect(await failed(dataFiles([{ setting: "GARDEN_DATA", file: "*/now/steps.json" }], { env: { GARDEN_DATA: data } })())).toEqual({ code: "unreadable", says: "wine/now/steps.json: a link" });
  });

  it("passes over a folder that is a link", async () => {
    const other = folder({ "steps.json": "9" });
    const data = folder({ "bread/steps.json": "1" });
    if (!tryLink(other, join(data, "linked"), "junction")) return;
    expect(await dataFiles(KINDS, { env: { GARDEN_DATA: data } })()).toEqual([{ id: "bread", doc: 1 }]);
  });
});
