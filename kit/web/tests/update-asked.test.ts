// An update asked from the page, tried whole (ADR-2026-12-26-kit-update-notice): a throwaway app with made-up data
// (update-garden.ts), its real server, and the update in a process of its own that stops that server and starts the next.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UpdateAnswer } from "../src/update/node.ts";
import { gardenServer, makeGarden, type Garden } from "./update-garden.ts";

const SLOW = 120_000;
let work: string, garden: Garden;

const json = async (path: string, init?: RequestInit) => (await (await fetch(garden.url + path, init)).json()) as unknown;
const state = async () => (await json("/api/app/update")) as UpdateAnswer;
const click = (to: string) => json("/api/app/update", { method: "POST", headers: { origin: garden.url, "content-type": "application/json" }, body: JSON.stringify({ to }) }) as Promise<{ ok: boolean; id: string }>;
/** What the page does: asks again through the server's absence, until the update has ended. */
const ended = (id: string) =>
  vi.waitFor(async () => {
    const { last } = await state();
    if (last?.id !== id || last.state === "running") throw new Error("still running");
    return last;
  }, { timeout: SLOW, interval: 300 });
const offered = (to: string) => vi.waitFor(async () => expect((await state()).offer?.to).toBe(to), { timeout: 30_000, interval: 200 });

beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "update-asked-"));
  garden = await makeGarden(work);
  garden.app("open", "--no-window");
}, SLOW);
afterEach(() => {
  garden.app("stop");
  rmSync(work, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, SLOW);

it("takes the new version on a click, with the data kept, and says so once it answers again", async () => {
  const to = garden.publish(gardenServer("2", `db.exec("INSERT INTO notes VALUES ('added by the new version')");`), "A pond");
  garden.app("stop");
  garden.app("open", "--no-window"); // the look at the start
  await offered(to);
  expect(await state()).toMatchObject({ offer: { news: ["A pond"] }, may: true, last: null });
  const { ok, id } = await click(to);
  expect(ok).toBe(true);
  expect(await ended(id)).toMatchObject({ state: "done" });
  expect(await json("/api/health")).toMatchObject({ version: "2" });
  expect(await json("/api/notes")).toContain("added by the new version");
  expect(garden.head()).toBe(to);
  expect(existsSync(join(garden.root, "data", "alert.txt"))).toBe(false);
  await vi.waitFor(async () => expect((await state()).may).toBe(true));
}, SLOW * 2);

it("brings the former version and its data back when the new one does not start, and says why", async () => {
  const from = garden.head();
  const to = garden.publish(gardenServer("2", `db.exec("INSERT INTO notes VALUES ('lost')"); process.exit(1);`), "A flood");
  garden.app("stop");
  garden.app("open", "--no-window");
  await offered(to);
  const last = await ended((await click(to)).id);
  expect(last).toMatchObject({ state: "back", code: "start" });
  expect(last.detail).toContain("the server did not start");
  expect(await json("/api/health")).toMatchObject({ version: "1" });
  expect(await json("/api/notes")).toEqual([]);
  expect(garden.head()).toBe(from);
}, SLOW * 2);

it("changes nothing when the folder is not ready, and tells the machine when no server is left", async () => {
  const from = garden.head();
  const to = garden.publish(gardenServer("2"), "A pond");
  garden.app("stop");
  garden.app("open", "--no-window");
  await offered(to);
  const record = readFileSync(join(garden.root, "data", "server.json"), "utf8");
  writeFileSync(join(garden.root, "package.json"), '{ "type": "module", "mine": true }\n');
  expect(await ended((await click(to)).id)).toMatchObject({ state: "refused", code: "refused" });
  expect(readFileSync(join(garden.root, "data", "server.json"), "utf8")).toBe(record); // never stopped
  expect(garden.head()).toBe(from);
  garden.app("stop");
  expect(garden.app("update", "--apply", "--expect", "0".repeat(40))).toContain("refused");
  expect(readFileSync(join(garden.root, "data", "alert.txt"), "utf8")).toContain("changed in this folder");
}, SLOW * 2);
