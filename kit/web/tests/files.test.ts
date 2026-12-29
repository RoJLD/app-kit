// The files of an app's records (ADR-2026-12-25-kit-files): the routes over real SQLite and real folders, a place
// that only takes images played here, the page's side over those routes, and the artifact's storage on its contract.
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appFiles, artifactFiles, createFiles, memoryFiles, typeOf } from "../src/client/files.js";
import { createRecords, memoryPlace } from "../src/client/records.js";
import { FILES_MIGRATION, fileName, filesRoutes, partOf, type FilePlace, type FilesOptions } from "../src/files/index.ts";
import { commonFile, commonFiles, fileIn, folderPlace } from "../src/files/node.ts";
import { immichPlace } from "../src/files/immich.ts";
import { fileSecrets } from "../src/secrets/node.ts";
import { HUB_FOLDER } from "../src/hub/folder.ts";
import { hubRequestAllowed } from "../src/hub/node.ts";
import { sqliteDb } from "../src/store/sqlite-node.ts";

// Real files, SQLite and esbuild: a loaded Windows PC took more than the five seconds of a test.
vi.setConfig({ testTimeout: 30_000 });

const made: string[] = [];
const folder = () => { const d = mkdtempSync(join(tmpdir(), "kit-files-")); made.push(d); return d; };
afterEach(() => made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const inside = (d: string) => (existsSync(d) ? readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name) : []);

/** A photo library: images only, and it may know a photo already. */
function library(known: string[] = []) {
  const kept = new Map<string, Uint8Array<ArrayBuffer>>();
  const state = { off: null as string | null, removed: [] as string[] };
  const place: FilePlace = {
    label: "Photothèque",
    notReady: () => state.off,
    takes: (type) => type.startsWith("image/"),
    async put(bytes) {
      const ref = `p-${new TextDecoder().decode(bytes)}`;
      kept.set(ref, bytes);
      return { ref, own: !known.includes(ref) };
    },
    get: async (ref) => kept.get(ref) ?? null,
    remove: async (ref) => { state.removed.push(ref); kept.delete(ref); },
  };
  return { place, kept, state };
}

function setup(options: Partial<FilesOptions> = {}, extra: Record<string, FilePlace> = {}) {
  const raw = new DatabaseSync(":memory:");
  raw.exec(FILES_MIGRATION);
  const own = folder();
  const clock = { t: Date.parse("2027-01-02T10:00:00Z") };
  const routes = filesRoutes({ db: sqliteDb(raw), places: { app: folderPlace(own), ...extra }, now: () => new Date(clock.t), mayChoose: () => true, ...options });
  const fetch = (async (url: string, init: RequestInit = {}) => routes.request(url, init as any)) as typeof globalThis.fetch;
  const files = createFiles({ places: [artifactFiles({ claude: undefined }), appFiles({ fetch, window: { location: { protocol: "http:" } } })] });
  const add = (text: string, name = "a.txt", type = "text/plain") => files.add(new Blob([text], { type }), { name });
  const get = (id: string, headers: Record<string, string> = {}, query = "") => routes.request(`/api/files/${id}${query}`, { headers });
  return { raw, own, clock, routes, files, add, get };
}

describe("the app's files", () => {
  it("keeps a file, gives it back whole and in parts, and names it for a download", async () => {
    const s = setup();
    expect(await s.files.ready).toBe(true);
    const ref = await s.add("bonjour", "C:\\scans\\Facture d’été (1).txt");
    expect(ref).toEqual({ id: expect.any(String), name: "Facture d’été (1).txt", type: "text/plain", bytes: 7 });
    expect(s.files.url(ref)).toBe(`/api/files/${ref.id}`);
    const res = await s.get(ref.id);
    expect(await res.text()).toBe("bonjour");
    expect(Object.fromEntries(res.headers)).toMatchObject({ "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "content-length": "7", "cache-control": expect.stringContaining("private") });
    expect(res.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''Facture%20d%E2%80%99%C3%A9t%C3%A9%20%281%29.txt");
    expect((await s.get(ref.id, {}, "?download")).headers.get("content-disposition")).toMatch(/^attachment/);
    const part = await s.get(ref.id, { range: "bytes=3-5" });
    expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, "bytes 3-5/7", "jou"]);
    expect((await s.get(ref.id, { range: "bytes=9-" })).status).toBe(416);
    expect((await s.get(ref.id, { "if-none-match": `"${ref.id}"` })).status).toBe(304);
  });

  it("never shows what could act as the app: a page, a drawing with a script", async () => {
    const s = setup();
    for (const [name, type] of [["x.html", "text/html"], ["x.svg", "image/svg+xml"], ["x.js", "text/javascript"], ["x", "bad type"]] as const) {
      const res = await s.get((await s.add("<script>1</script>", name, type)).id);
      expect(res.headers.get("content-type")).toBe("application/octet-stream");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
      expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    }
  });

  it("refuses an empty or too large file, another site's page and nobody", async () => {
    const s = setup({ maxBytes: 5 });
    await expect(s.add("")).rejects.toThrow("vide");
    await expect(s.add("123456")).rejects.toMatchObject({ name: "FilesError", code: 413 });
    const post = (headers: Record<string, string>, at = "") => s.routes.request(`/api/files${at}`, { method: "POST", headers, body: "x" });
    expect((await post({})).status).toBe(403);
    expect((await post({ "x-file-name": "a", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post({ "x-file-name": "%E0" })).status).toBe(400);
    expect((await post({ "content-type": "text/plain" }, "/move")).status).toBe(403);
    expect(inside(s.own)).toEqual([]);
    const nobody = setup({ ownerOf: () => null });
    await expect(nobody.add("x")).rejects.toMatchObject({ code: 401 });
  });

  it("keeps two people's files apart, and the setting to the one who may choose", async () => {
    let who = "ana";
    const s = setup({ ownerOf: () => who, mayChoose: () => who === "ana" });
    const ref = await s.add("à moi");
    who = "ben";
    expect((await s.get(ref.id)).status).toBe(404);
    await expect(s.files.remove(ref)).rejects.toMatchObject({ code: 404 });
    expect((await s.files.setting()).mayChoose).toBe(false);
    await expect(s.files.choose({ files: "app" })).rejects.toMatchObject({ code: 403 });
  });

  it("lets nobody change the setting unless the app says who, and tells the others no address", async () => {
    const general = { folder: () => "D:\\Partage", setFolder: vi.fn(async () => null), setDefaults: vi.fn() };
    const immich = { address: () => "http://192.168.1.10:2283", link: vi.fn(async () => null), unlink: vi.fn() };
    const away = folderPlace(join(folder(), "Partage"), { label: "Espace commun", make: false });
    const refusals = (s: ReturnType<typeof setup>) => Promise.all([s.files.choose({ files: "app", everywhere: true }), s.files.reset(), s.files.folder("/tmp"), s.files.linkImmich("http://ailleurs.example", "k"), s.files.unlinkImmich()]
      .map((p) => p.then(() => "done", (e: any) => e.code)));
    for (const mayChoose of [undefined, () => false, hubRequestAllowed]) {
      const s = setup({ general, immich, mayChoose }, { common: away });
      // From another machine, through a proxy: hubRequestAllowed says no.
      const res = await s.routes.request("http://pc.tail.ts.net/api/files", { headers: { "x-forwarded-for": "100.64.0.7" } });
      const said = await res.text();
      expect(JSON.parse(said)).toMatchObject({ mayChoose: false, immich: null, folder: null });
      expect(said).not.toMatch(/Partage|192\.168/);
      expect(await refusals(s)).toEqual([403, 403, 403, 403, 403]);
    }
    expect([general.setFolder, general.setDefaults, immich.link, immich.unlink].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it("lets this PC's own page change it with the hub's guard", async () => {
    const s = setup({ mayChoose: hubRequestAllowed });
    const headers = { host: "127.0.0.1:8790", origin: "http://127.0.0.1:8790", "sec-fetch-site": "same-origin", "content-type": "application/json" };
    const ask = (more: Record<string, string>) => s.routes.request("http://127.0.0.1:8790/api/files/choice", { method: "POST", headers: { ...headers, ...more }, body: '{"files":"app"}' });
    expect((await ask({})).status).toBe(200);
    expect((await ask({ "x-forwarded-for": "100.64.0.7" })).status).toBe(403);
  });

  it("brings a removed file back for 30 days, then erases it, unless another record has the same", async () => {
    const s = setup();
    const [a, twin, b] = [await s.add("same"), await s.add("same", "autre.txt"), await s.add("alone")];
    expect(inside(s.own)).toHaveLength(2);
    const { undo } = await s.files.remove(a);
    expect((await s.get(a.id)).status).toBe(404);
    await undo();
    expect((await s.get(a.id)).status).toBe(200);
    await s.files.remove(a);
    await s.files.remove(b);
    s.clock.t += 29 * 86400_000;
    await s.add("sweeps");
    expect(inside(s.own)).toHaveLength(3);
    s.clock.t += 2 * 86400_000;
    await s.add("sweeps again");
    expect(inside(s.own)).toHaveLength(3); // « alone » is gone, « same » is still its twin's
    expect(await (await s.get(twin.id)).text()).toBe("same");
  });
});

it("follows the records: a file nobody names any more goes, an undo brings it back", async () => {
  const s = setup();
  const records = createRecords({ lists: ["papers"], places: [memoryPlace()] });
  await records.ready;
  const stop = s.files.follow(records);
  const [scan, other] = [await s.add("scan"), await s.add("other")];
  records.put("papers", { id: "p", pages: [{ scan }], cover: other });
  const status = async (ref: { id: string }) => { await new Promise((r) => setTimeout(r, 20)); return (await s.get(ref.id)).status; };
  expect(await status(scan)).toBe(200);
  records.remove("papers", "p");
  expect([await status(scan), await status(other)]).toEqual([404, 404]);
  records.undo();
  expect([await status(scan), await status(other)]).toEqual([200, 200]);
  records.redo();
  expect(await status(scan)).toBe(404);
  stop();
  records.close();
});

describe("the place, a setting", () => {
  it("follows the choice for the next files, reads the others where they are, and moves them when asked", async () => {
    const common = folder(), lib = library();
    const s = setup({}, { common: folderPlace(common, { label: "Espace commun", make: false }), photos: lib.place });
    const first = [await s.add("one", "1.txt"), await s.add("two", "2.jpg", "image/jpeg")];
    expect((await s.files.setting()).places.map((p: any) => [p.name, p.files, p.images, p.others])).toEqual([["app", 2, true, true], ["common", 0, true, true], ["photos", 0, true, false]]);
    await s.files.choose({ files: "common", images: "photos" });
    const [doc, photo] = [await s.add("three", "3.txt"), await s.add("four", "4.png", "image/png")];
    expect([inside(s.own).length, inside(common).length, [...lib.kept.keys()]]).toEqual([2, 1, ["p-four"]]);
    for (const [ref, text] of [[first[0], "one"], [first[1], "two"], [doc, "three"], [photo, "four"]] as const) expect(await (await s.get(ref!.id)).text()).toBe(text);
    expect((await s.files.setting()).elsewhere).toBe(2);
    const seen: number[][] = [];
    expect(await s.files.move((done, total) => seen.push([done, total]))).toEqual({ moved: 2, failed: [] });
    expect(seen).toEqual([[2, 2]]);
    expect([inside(s.own).length, inside(common).length, lib.kept.size]).toEqual([0, 2, 2]);
    expect(await (await s.get(first[1]!.id)).text()).toBe("two");
    expect(await s.files.reset()).toMatchObject({ choice: { files: "app", images: null, by: "none" } });
  });

  it("moves many, some at a time, and leaves where it was what cannot be moved", async () => {
    const common = folder();
    const s = setup({}, { common: folderPlace(common, { make: false }) });
    const refs = [];
    for (let i = 0; i < 23; i += 1) refs.push(await s.add(`file ${i}`, `${i}.txt`));
    const lost = s.raw.prepare("SELECT ref FROM files WHERE id = ?").get(refs[4]!.id) as { ref: string };
    rmSync(fileIn(s.own, lost.ref));
    await s.files.choose({ files: "common" });
    const steps: number[] = [];
    const out = await s.files.move((done) => steps.push(done));
    expect(out).toEqual({ moved: 22, failed: [{ id: refs[4]!.id, name: "4.txt", why: expect.stringContaining("plus là") }] });
    expect(steps).toEqual([10, 20, 23]);
    expect(inside(common)).toHaveLength(22);
  });

  it("never keeps a file somewhere else in silence when the chosen place is away", async () => {
    const disk = folder();
    const s = setup({}, { common: folderPlace(disk, { label: "Espace commun", make: false }) });
    await s.files.choose({ files: "common" });
    const ref = await s.add("there");
    renameSync(disk, `${disk}-unplugged`);
    made.push(`${disk}-unplugged`);
    await expect(s.add("now")).rejects.toThrow("Espace commun : son dossier n'est pas accessible");
    expect(existsSync(disk)).toBe(false);
    const res = await s.get(ref.id);
    expect([res.status, ((await res.json()) as any).why]).toEqual([404, expect.stringContaining("n'est pas accessible")]);
    // A file waiting to be erased is not forgotten while its place is away.
    await s.files.remove(ref);
    s.clock.t += 40 * 86400_000;
    await s.files.choose({ files: "app" });
    await s.add("elsewhere");
    expect(s.raw.prepare("SELECT COUNT(*) AS n FROM files WHERE place = 'common'").get()).toEqual({ n: 1 });
    renameSync(`${disk}-unplugged`, disk);
    await s.add("again");
    expect(inside(disk)).toEqual([]);
  });

  it("takes the hub's general choice until this app has its own, and ignores a place it does not have", async () => {
    const lib = library();
    let general: any = { files: "nowhere", images: "photos" };
    const s = setup({ defaults: () => general }, { photos: lib.place });
    await s.add("x", "x.jpg", "image/jpeg");
    expect(lib.kept.size).toBe(1);
    expect((await s.files.setting()).choice).toEqual({ files: "app", images: "photos", by: "hub" });
    await s.files.choose({ files: "app" });
    expect((await s.files.setting()).choice).toEqual({ files: "app", images: null, by: "app" });
    await expect(s.files.choose({ files: "photos" })).rejects.toThrow("ne prend que des images");
    await expect(s.files.choose({ files: "other" })).rejects.toMatchObject({ code: 400 });
    lib.state.off = "éteinte";
    await expect(s.files.choose({ files: "app", images: "photos" })).rejects.toThrow("Photothèque : éteinte");
  });

  it("never erases from a library a photo it had before the app", async () => {
    const lib = library(["p-mine"]);
    const s = setup({}, { photos: lib.place });
    await s.files.choose({ files: "app", images: "photos" });
    const [mine, new_] = [await s.add("mine", "m.jpg", "image/jpeg"), await s.add("new", "n.jpg", "image/jpeg")];
    await s.files.remove(mine);
    await s.files.remove(new_);
    s.clock.t += 31 * 86400_000;
    await s.add("sweeps");
    expect(lib.state.removed).toEqual(["p-new"]);
  });
});

describe("the folder common to the apps", () => {
  it("is named once for all of them, each in its own part, and gives the general choice", async () => {
    const pc = folder(), shared = folder();
    const file = commonFile({ LOCALAPPDATA: pc });
    expect(file).toBe(join(pc, HUB_FOLDER, "files.json"));
    // The hub's own launch adds HUB_CACHE; Windows, the icon and the app's update do not: one setting for all four.
    expect(commonFile({ LOCALAPPDATA: pc, HUB_CACHE: join(pc, "elsewhere") })).toBe(file);
    const app = (id: string) => {
      const c = commonFiles({ app: id, file });
      return setup({ defaults: c.defaults, general: c }, { common: c.place });
    };
    const [plan, sound] = [app("plan"), app("sound")];
    expect(await plan.files.setting()).toMatchObject({ folder: "", places: [{ name: "app" }, { name: "common", notReady: expect.stringContaining("aucun dossier") }] });
    await expect(plan.files.choose({ files: "common" })).rejects.toThrow("Espace commun : aucun dossier");
    for (const bad of ["", "relative/one", join(shared, "missing")]) await expect(plan.files.folder(bad)).rejects.toMatchObject({ code: 400 });
    expect(await plan.files.folder(` ${shared} `)).toEqual({ folder: shared });
    await plan.files.choose({ files: "common", everywhere: true });
    expect((await sound.files.setting()).choice).toEqual({ files: "common", images: null, by: "hub" });
    const [a, b] = [await plan.add("one"), await sound.add("two")];
    expect([inside(join(shared, "plan")), inside(join(shared, "sound"))].map((l) => l.length)).toEqual([1, 1]);
    expect(await (await sound.get(b.id)).text()).toBe("two");
    expect((await plan.get(a.id)).status).toBe(200);
    // Files are there: the folder is not changed under them.
    await expect(sound.files.folder(folder())).rejects.toThrow("déjà rangés");
    writeFileSync(file, "{");
    expect((await sound.files.setting()).choice).toMatchObject({ files: "app", by: "none" });
    expect(() => commonFiles({ app: "../x" })).toThrow();
  });
  it("cannot be named by a person who may not choose", async () => {
    const c = commonFiles({ app: "a", file: join(folder(), "files.json") });
    const s = setup({ ownerOf: () => "ana", mayChoose: undefined, general: c }, { common: c.place });
    await expect(s.files.folder(folder())).rejects.toMatchObject({ code: 403 });
    expect(c.folder()).toBeNull();
  });
});

/** Immich as its 4.0.1 contract says: who may do what by key, a photo known by its content, a trash. */
function fakeImmich(permissions: string[] = ["asset.upload", "asset.download", "asset.delete"]) {
  const photos = new Map<string, { bytes: Uint8Array; name: string; trashed: boolean }>();
  const state = { key: "a-good-key-123", down: false, headers: [] as Headers[] };
  const fetch = (async (url: string, init: any) => {
    if (state.down) throw new TypeError("down");
    expect(init.redirect).toBe("error");
    const at = new URL(url), headers = new Headers(init.headers);
    if (at.origin !== "http://192.168.1.10:2283") return new Response("<html>", { status: 200 });
    if (headers.get("x-api-key") !== state.key) return Response.json({ message: "Invalid API key" }, { status: 401 });
    if (at.pathname === "/api/api-keys/me") return Response.json({ id: "k", permissions });
    if (at.pathname === "/api/assets" && init.method === "POST") {
      const form = await new Response(init.body).formData();
      const file = form.get("assetData") as File;
      expect(form.get("fileCreatedAt")).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
      const bytes = new Uint8Array(await file.arrayBuffer());
      for (const [id, p] of photos) if (Buffer.from(p.bytes).equals(Buffer.from(bytes))) return Response.json({ id, status: "duplicate" });
      const id = crypto.randomUUID();
      photos.set(id, { bytes, name: String(form.get("filename")), trashed: false });
      return Response.json({ id, status: "created" }, { status: 201 });
    }
    if (init.method === "DELETE") {
      const { ids, force } = JSON.parse(init.body);
      expect(force).toBeUndefined();
      for (const id of ids) photos.get(id)!.trashed = true;
      return new Response(null, { status: 204 });
    }
    const p = photos.get(at.pathname.split("/")[3]!);
    return p ? new Response(p.bytes as any) : Response.json({ message: "Not found or no asset.download access" }, { status: 400 });
  }) as unknown as typeof globalThis.fetch;
  return { photos, state, fetch };
}

describe("Immich", () => {
  const linked = (fake: ReturnType<typeof fakeImmich>) => {
    const secrets = fileSecrets({ env: { BRAIN_HOME: folder() } });
    const immich = immichPlace({ secrets, fetch: fake.fetch });
    return { secrets, immich, s: setup({ immich }, { immich: immich.place }) };
  };
  const URL_ = "http://192.168.1.10:2283";

  it("is linked once its key was tried, and never shows it", async () => {
    const fake = fakeImmich();
    const { s, secrets } = linked(fake);
    await expect(s.files.choose({ files: "app", images: "immich" })).rejects.toThrow("Immich n'est pas encore relié");
    for (const [url, key, why] of [["x", "k", "vérifier"], ["http://photos.example.com", fake.state.key, "https://"], [URL_, "", "Collez"], [URL_, "a-wrong-key", "refuse la clé"], ["http://localhost:1", fake.state.key, "pas Immich"]] as const) await expect(s.files.linkImmich(url, key)).rejects.toThrow(why);
    expect(secrets.read("hub-immich")).toBe("");
    expect(await s.files.linkImmich(`${URL_}/api/`, ` ${fake.state.key} `)).toEqual({ immich: URL_ });
    expect(JSON.stringify(await s.files.setting())).not.toContain(fake.state.key);
    await s.files.linkImmich(URL_, ""); // the same address: its key is kept
    const weak = fakeImmich(["asset.upload"]);
    await expect(linked(weak).s.files.linkImmich(URL_, weak.state.key)).rejects.toThrow("La clé n'a pas ces droits : asset.download, asset.delete.");
  });

  it("takes the images, gives them back, and never trashes a photo it had before", async () => {
    const fake = fakeImmich();
    const mine = crypto.randomUUID();
    fake.photos.set(mine, { bytes: new TextEncoder().encode("holiday"), name: "mine.jpg", trashed: false });
    const { s } = linked(fake);
    await s.files.linkImmich(URL_, fake.state.key);
    await s.files.choose({ files: "app", images: "immich" });
    const [known, fresh, pdf, svg] = [await s.add("holiday", "a.jpg", "image/jpeg"), await s.add("site", "b.jpg", "image/jpeg"), await s.add("plan", "c.pdf", "application/pdf"), await s.add("<svg/>", "d.svg", "image/svg+xml")];
    expect(fake.photos.size).toBe(2);
    expect(inside(s.own)).toHaveLength(2);
    for (const [ref, text] of [[known, "holiday"], [fresh, "site"], [pdf, "plan"], [svg, "<svg/>"]] as const) expect(await (await s.get(ref.id)).text()).toBe(text);
    await expect(s.files.unlinkImmich()).rejects.toThrow("2 fichier(s) de cette app sont dans Immich");
    for (const ref of [known, fresh]) await s.files.remove(ref);
    s.clock.t += 31 * 86400_000;
    await s.add("sweeps");
    expect([...fake.photos.values()].map((p) => [p.name, p.trashed])).toEqual([["mine.jpg", false], ["b.jpg", true]]);
    await s.files.unlinkImmich();
    expect((await s.files.setting()).immich).toBe("");
  });

  it("says when it does not answer, and keeps nothing elsewhere meanwhile", async () => {
    const fake = fakeImmich();
    const { s } = linked(fake);
    await s.files.linkImmich(URL_, fake.state.key);
    await s.files.choose({ files: "app", images: "immich" });
    fake.state.down = true;
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    await expect(s.add("x", "x.jpg", "image/jpeg")).rejects.toThrow("Immich : Immich ne répond pas");
    clock.mockRestore();
    expect(inside(s.own)).toEqual([]);
  });
});

describe("a folder", () => {
  it("names a file by its content, repairs a cut one, and reads nothing outside", async () => {
    const d = folder(), place = folderPlace(d);
    const bytes = new TextEncoder().encode("abc");
    const { ref } = await place.put(bytes, {} as any);
    expect(ref).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    writeFileSync(fileIn(d, ref), "a");
    await place.put(bytes, {} as any);
    expect(readFileSync(fileIn(d, ref), "utf8")).toBe("abc");
    expect(inside(d)).toEqual([ref]);
    expect(await place.get("0".repeat(64))).toBeNull();
    await expect(place.get("../../etc/passwd")).rejects.toThrow();
  });
});

it("names and parts", () => {
  expect(["../../a.pdf", "a\u202egpj.exe", " ", 'a<b>:"c".txt', `${"x".repeat(200)}.jpeg`].map(fileName)).toEqual(["a.pdf", "agpj.exe", "fichier", "a b c .txt", `${"x".repeat(145)}.jpeg`]);
  expect([null, "bytes=0-", "bytes=-3", "bytes=2-99", "bytes=5-2", "bytes=0-1,3-4", "bytes=-", "bytes=10-", "bytes=-0"].map((r) => partOf(r, 10))).toEqual([null, { from: 0, to: 9 }, { from: 7, to: 9 }, { from: 2, to: 9 }, null, null, null, "none", "none"]);
  expect([["", "a.CSV"], ["application/vnd.ms-excel", "a.csv"], ["text/plain;charset=utf-8", "a"], ["", "photo.heic"], ["", "x.bin"], ["image/png", "a.jpg"]].map(([type, name]) => typeOf(new Blob([], { type: type! }), name!))).toEqual(["text/csv", "text/csv", "text/plain", "image/heic", "application/octet-stream", "image/png"]);
});

describe("the files beside the records", () => {
  const away = { name: "artifact", open: async () => true, add: async () => ({ id: "kept", name: "a", type: "image/png", bytes: 1 }), url: () => "/_blob/kept", remove: async () => undefined };

  it("lives in memory when the records do, and is read back whole", async () => {
    const records = createRecords({ lists: ["pages"], places: [] });
    const files = createFiles({ places: [away], records });
    expect(await files.ready).toBe(true);
    expect(files.where()).toBe("memory");
    const ref = await files.add(new Blob(["un trait"]), { name: "a.png" });
    expect(ref).toMatchObject({ name: "a.png", type: "image/png", bytes: 8 });
    expect(files.url(ref)).toMatch(/^blob:/);
    const { undo } = await files.remove(ref);
    await undo();
    const back = await files.blob(ref);
    expect([back.type, await back.text()]).toEqual(["image/png", "un trait"]);
    await expect(files.blob({ id: "none" })).rejects.toThrow("n'est plus là");
  });

  it("shows the artifact's files to a reader, who can add none", async () => {
    const files = createFiles({ places: [artifactFiles({ claude: { use: async () => null } })], fetch: (async () => new Response("x")) as any });
    expect(await files.ready).toBe(false);
    expect(files.url({ id: "a1" })).toBe("/_blob/a1");
    expect(await (await files.blob({ id: "a1" })).text()).toBe("x");
    await expect(files.add(new Blob(["x"]))).rejects.toThrow("Aucun fichier");
  });

  it("never keeps in memory what kept records would name", async () => {
    const records = { ready: Promise.resolve(), status: () => ({ keeps: true }) };
    expect(await createFiles({ places: [memoryFiles()], records }).ready).toBe(false);
    const both = createFiles({ places: [memoryFiles(), away], records });
    await both.ready;
    expect(both.where()).toBe("artifact");
    expect(await createFiles({ places: [away], records: { ...records, ready: Promise.reject(new Error("no")) } }).ready).toBe(false);
  });

  it("draws the page again once the files have an address, the page doing nothing for it", async () => {
    const slow = () => { let open: (v: boolean) => void; const place = { ...away, open: () => new Promise<boolean>((r) => { open = r; }) }; return { place, open: (v: boolean) => open(v) }; };
    for (const how of ["given", "followed", "both"]) {
      const records = createRecords({ lists: ["t"], places: [memoryPlace({ t: [{ id: "a" }] })] });
      const { place, open } = slow();
      const files = createFiles({ places: how === "followed" ? [place] : [{ ...place, name: "memory" }], ...(how === "followed" ? {} : { records }) });
      if (how !== "given") files.follow(records);
      const seen: string[] = [];
      records.subscribe(() => seen.push(files.url({ id: "x" })));
      await records.ready;
      await new Promise((r) => setTimeout(r, 5));
      expect(new Set(seen)).toEqual(new Set([""]));
      const before = seen.length;
      open(true);
      await new Promise((r) => setTimeout(r, 5));
      expect(seen.slice(before)).toEqual([files.url({ id: "x" })]);
      expect(seen.at(-1)).not.toBe("");
      records.close();
    }
  });

  it("reads a kept file by its address, and says when it is gone", async () => {
    const fetch = vi.fn(async (at: any) => (at === "/_blob/kept" ? new Response("x") : new Response("", { status: 404 })));
    const files = createFiles({ places: [away], fetch: fetch as any });
    expect(await (await files.blob({ id: "kept" })).text()).toBe("x");
    fetch.mockResolvedValueOnce(new Response("", { status: 404 }));
    await expect(files.blob({ id: "kept" })).rejects.toThrow("n'est plus là");
    fetch.mockRejectedValueOnce(new TypeError("network"));
    await expect(files.blob({ id: "kept" })).rejects.toThrow("pour le moment");
  });

  it("follows the bare ids of before when told where they are", async () => {
    const removed: string[] = [], restored: string[] = [];
    const place = { ...away, remove: async ({ id }: any) => void removed.push(id), restore: async ({ id }: any) => void restored.push(id) };
    const records = createRecords({ lists: ["pages"], places: [memoryPlace()] });
    await records.ready;
    await records.put("pages", { id: "p", image: "old-1" });
    const files = createFiles({ places: [place] });
    files.follow(records, { also: (lists) => (lists.pages ?? []).filter((p) => typeof p.image === "string").map((p) => ({ id: p.image })) });
    await records.remove("pages", "p");
    await vi.waitFor(() => expect(removed).toEqual(["old-1"]));
    await records.undo();
    await vi.waitFor(() => expect(restored).toEqual(["old-1"]));
  });
});

describe("an artifact's storage", () => {
  it("keeps, shows and removes, the removal late enough to be taken back", async () => {
    const calls: any[] = [];
    let fail: any = { code: "store_unavailable" };
    const assets = {
      upload: async (blob: Blob, o: any) => { if (fail) { const e = fail; fail = null; throw e; } calls.push(["up", o.type]); return { id: "a1", url: "/_blob/a1", sizeBytes: blob.size, contentType: o.type }; },
      delete: async (id: string) => { calls.push(["del", id]); return { deleted: true }; },
    };
    const files = createFiles({ places: [artifactFiles({ claude: { use: async () => assets } })] });
    expect(files.url({ id: "a1" })).toBe("");
    const ref = await files.add(new Blob(["a;b"]), { name: "x.csv" });
    expect(ref).toEqual({ id: "a1", name: "x.csv", type: "text/csv", bytes: 3 });
    expect([files.url(ref), files.where()]).toEqual(["/_blob/a1", "artifact"]);
    vi.useFakeTimers();
    await (await files.remove(ref)).undo();
    await files.remove(ref, { afterMs: 1000 });
    await vi.advanceTimersByTimeAsync(70_000);
    vi.useRealTimers();
    expect(calls).toEqual([["up", "text/csv"], ["del", "a1"]]);
    fail = { code: "unsupported_type", message: "This artifact takes no HEIC." };
    await expect(files.add(new Blob(["x"]), { name: "x.heic" })).rejects.toMatchObject({ code: "unsupported_type", message: "This artifact takes no HEIC." });
    await expect(files.setting()).rejects.toMatchObject({ code: "nowhere" });
  });

  it("removes a day later what no record names any more, never what an undo brought back", async () => {
    const gone: string[] = [], kept = new Map<string, string>();
    const window = { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } };
    const assets = { upload: async () => ({}), delete: async (id: string) => void gone.push(id) };
    const file = (id: string) => ({ id, name: "a.png", type: "image/png", bytes: 1 });
    const start = { t: [{ id: "1", f: file("x") }, { id: "2", f: file("y") }] };
    const open = async (initial: any) => {
      const records = createRecords({ lists: ["t"], places: [memoryPlace(initial)] });
      const files = createFiles({ places: [artifactFiles({ claude: { use: async () => assets } })], window });
      await records.ready;
      files.follow(records);
      await new Promise((r) => setTimeout(r, 5));
      return records;
    };
    const a = await open(start);
    a.remove("t", "1");
    a.remove("t", "2");
    await new Promise((r) => setTimeout(r, 5));
    a.undo();
    await new Promise((r) => setTimeout(r, 5));
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * 86400_000);
    await open({ t: [{ id: "2", f: file("y") }] });
    now.mockRestore();
    expect(gone).toEqual(["x"]);
    expect(kept.get("hubkit:files-left")).toBe("{}");
  });

  it("says so when nothing can be kept", async () => {
    const files = createFiles({ places: [artifactFiles({ claude: { use: async () => null } })] });
    expect(await files.ready).toBe(false);
    await expect(files.add(new Blob(["x"]))).rejects.toMatchObject({ code: "nowhere" });
  });
});
