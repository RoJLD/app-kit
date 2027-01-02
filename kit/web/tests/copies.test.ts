// @vitest-environment happy-dom
// Where the last copy of an app's data is (src/copies, client/copies.js): the newest whole one of the app's own and the
// hub's, told to this computer's page alone, and what the page says of it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readConfig } from "../src/alone/config.ts";
import { mountCopies } from "../src/client/copies.js";
import { COPIES_PATH, copiesRoutes, lastCopy } from "../src/copies/node.ts";

let home: string, root: string, hub: string;
const put = (file: string, text = "x") => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
const kit = (alone: object) => put(join(root, "kit.json"), JSON.stringify({ app: "garden", alone: { port: 8999, ...alone } }));
const last = () => lastCopy({ root, port: 8999, hubFolders: [hub] });
const own = (name: string) => put(join(readConfig(root, 8999).copies, name));
const day = (d: string, said: object | string) => dirname(put(join(hub, "backups", "garden", d, "backup.json"), typeof said === "string" ? said : JSON.stringify(said)));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "copies-"));
  [root, hub] = [join(home, "garden"), join(home, "hub")];
  vi.stubEnv("BRAIN_HOME", join(home, "brain"));
  vi.stubEnv("HUB_APP_COPIES", "");
  kit({});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

it("is null while nothing copied the app", () => expect(last()).toBeNull());

it("is the newest of the app's own copies and the hub's", () => {
  own("app-2027-01-01T080000000Z.db");
  const mine = own("app-2027-01-02T085433399Z.db");
  const theirs = day("2027-01-02", { ok: true, time: "2027-01-02T08:36:29.989Z" });
  expect(last()).toEqual({ by: "app", at: "2027-01-02T08:54:33.399Z", path: mine });
  day("2027-01-02", { ok: true, time: "2027-01-02T12:30:00.000Z" });
  expect(last()).toEqual({ by: "hub", at: "2027-01-02T12:30:00.000Z", path: theirs });
});

it("leaves out a day of the hub that did not end well", () => {
  const whole = day("2026-12-31", { ok: true, time: "2026-12-31T12:30:00.000Z" });
  day("2027-01-01", { ok: false, time: "2027-01-01T12:30:00.000Z" });
  day("2027-01-02", '{"ok": tr');
  expect(last()?.path).toBe(whole);
});

it("of an app whose data is outside its folder, counts the copies of that folder alone", () => {
  kit({ folder: { env: "GARDEN_DATA", app_data: "garden" } });
  vi.stubEnv("GARDEN_DATA", join(home, "plots"));
  own("app-2027-01-02T085433399Z.db");
  put(join(home, "plots", "beds.yaml"));
  expect(last()).toBeNull();
  own("files-2027-01-01T080000000Z/beds.yaml");
  expect(last()?.at).toBe("2027-01-01T08:00:00.000Z");
});

it("answers this computer's own page alone, and does not say « none » when it could not read", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const routes = copiesRoutes({ root, port: 8999, hubFolders: [hub] });
  const get = (host: string) => routes.request(`http://${host}${COPIES_PATH}`, { headers: { host } });
  expect(await (await get("127.0.0.1:8999")).json()).toEqual({ ok: true, last: null });
  expect((await get("garden.example.org")).status).toBe(403);
  put(join(root, "kit.json"), "{");
  const res = await get("127.0.0.1:8999");
  expect([res.status, await res.json(), warned.mock.calls.length]).toEqual([500, { ok: false, code: "unread" }, 1]);
});

const page = async (answer: object, status = 200, now = "2027-01-02T12:00:00Z") => {
  document.body.innerHTML = "<section id=copies hidden></section>";
  const { el } = await mountCopies("#copies", { ask: (async () => new Response(JSON.stringify(answer), { status })) as typeof fetch, now: () => Date.parse(now) });
  return { el, words: el.textContent!.replaceAll("\u00a0", " "), state: el.querySelector("[role=status]")?.getAttribute("data-ui-state") };
};

it("says when and where in the page, and that an old copy is a trouble", async () => {
  const copy = { by: "hub", at: "2027-01-02T08:36:29.989Z", path: "C:\\copies\\garden" };
  const fresh = await page({ ok: true, last: copy });
  expect([fresh.el.hidden, fresh.state]).toEqual([false, "ok"]);
  for (const said of ["2 janvier 2027", "sauvegarde du hub", "C:\\copies\\garden"]) expect(fresh.words).toContain(said);
  const old = await page({ ok: true, last: copy }, 200, "2027-01-05T12:00:00Z");
  expect([old.state, old.words.includes("plus de deux jours")]).toEqual(["error", true]);
});

it("says that there is none, or that it does not know; another device sees nothing", async () => {
  expect((await page({ ok: true, last: null })).words).toContain("Aucune copie trouvée");
  expect((await page({ ok: false, code: "unread" }, 500)).words).toContain("n'ont pas pu être lues");
  expect((await page({ ok: false, code: "local" }, 403)).el.hidden).toBe(true);
});
