// The person's answers on the exchanges between their apps (src/links): nothing is given without a yes, whoever asks, in
// TypeScript or in Python, and a no takes back what was given.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { feedPath } from "../src/feeds/index.ts";
import { answerLink, linkedRoot, LINKS_PATH, linksRoutes, linkState, readLinks, type DeclaredLink } from "../src/links/node.ts";

vi.setConfig({ testTimeout: 30_000 });
const CONTRACTS = join(import.meta.dirname, "../../../contracts");
const { assertSupported, validate } = (await import(pathToFileURL(join(CONTRACTS, "tools/schema.mjs")).href)) as {
  assertSupported(schema: unknown): unknown;
  validate(schema: unknown, value: unknown): unknown[];
};

let home: string, file: string, common: string;
const harvest = { from: "garden", to: "kitchen", topic: "garden/harvest" };
const other = { ...harvest, to: "market" };
const given = (at: string) => {
  const path = feedPath(at, "garden", "personal", "garden/harvest");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "{}");
  return path;
};
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "links-"));
  file = join(home, "brain", "app-links.json");
  common = join(home, "common");
  mkdirSync(common);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

describe("the answers", () => {
  it("are no until the person says yes, one exchange at a time", () => {
    expect([linkState(harvest, file), linkedRoot(harvest, file), existsSync(file)]).toEqual(["asked", null, false]);
    answerLink(harvest, true, { file, known: common });
    expect([linkState(harvest, file), linkedRoot(harvest, file)]).toEqual(["allowed", common]);
    for (const not of [other, { from: "kitchen", to: "garden", topic: harvest.topic }, { ...harvest, topic: "garden" }]) expect([linkState(not, file), linkedRoot(not, file)]).toEqual(["asked", null]);
  });

  it("follow the schema, and leave nothing else beside", () => {
    answerLink(harvest, true, { file, known: common });
    answerLink(other, false, { file });
    const schema = JSON.parse(readFileSync(join(CONTRACTS, "schemas/app-links-1.schema.json"), "utf8"));
    assertSupported(schema);
    expect(validate(schema, JSON.parse(readFileSync(file, "utf8")))).toEqual([]);
    expect(readdirSync(dirname(file))).toEqual(["app-links.json"]);
  });

  it("keep one folder for every app, the first one known, else one of the brain's", () => {
    answerLink(harvest, true, { file });
    const shared = join(home, "brain", "app-shared");
    expect(linkedRoot(harvest, file)).toBe(shared);
    answerLink(other, true, { file, known: common });
    expect([linkedRoot(other, file), existsSync(shared)]).toEqual([shared, true]);
  });

  it("refuse a yes while the folder is away, and keep nothing of it", () => {
    expect(() => answerLink(harvest, true, { file, known: join(home, "unplugged") })).toThrow("not there");
    expect(linkState(harvest, file)).toBe("asked");
  });

  it("take back what was given, once nobody may read it", () => {
    answerLink(harvest, true, { file, known: common });
    answerLink(other, true, { file });
    const path = given(common);
    answerLink(other, false, { file });
    expect([existsSync(path), linkState(other, file)]).toEqual([true, "refused"]);
    answerLink(harvest, false, { file });
    expect([existsSync(path), linkedRoot(harvest, file)]).toEqual([false, null]);
  });

  it("take back what an app gave before the question existed", () => {
    const path = given(common);
    answerLink(harvest, false, { file, known: common });
    expect(existsSync(path)).toBe(false);
  });

  it("wait for their turn, and do not wait for an app that stopped in the middle", () => {
    mkdirSync(dirname(file));
    writeFileSync(`${file}.lock`, "");
    utimesSync(`${file}.lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    answerLink(harvest, false, { file });
    expect(linkState(harvest, file)).toBe("refused");
    writeFileSync(`${file}.lock`, "");
    expect(() => answerLink(harvest, true, { file, known: common })).toThrow("another app");
  });

  it("put a damaged file aside and ask again, and never touch a newer one", () => {
    mkdirSync(dirname(file));
    writeFileSync(file, "{ half");
    answerLink(other, false, { file });
    expect([readFileSync(`${file}.damaged`, "utf8"), linkState(other, file), linkState(harvest, file)]).toEqual(["{ half", "refused", "asked"]);
    const newer = JSON.stringify({ v: 2, folder: common, links: [] });
    writeFileSync(file, newer);
    expect(() => answerLink(harvest, true, { file })).toThrow("newer");
    expect(readFileSync(file, "utf8")).toBe(newer);
  });
});

// What each reader answers of the same file: the two must never differ.
const PYTHON = ["python3", "python"].find((p) => spawnSync(p, ["--version"]).status === 0);
describe("the same file read in TypeScript and in Python", () => {
  const yes = { ...harvest, allowed: true, at: "2026-12-24T17:00:00Z" };
  const cases: [string, unknown, boolean][] = [
    ["a yes", { v: 1, folder: "@", links: [yes] }, true],
    ["a key one does not know", { v: 1, folder: "@", links: [{ ...yes, by: "x" }], more: 1 }, true],
    ["a no", { v: 1, folder: "@", links: [{ ...yes, allowed: false }] }, false],
    ["no answer", { v: 1, folder: "@", links: [] }, false],
    ["an answer on another app", { v: 1, folder: "@", links: [{ ...yes, to: "market" }] }, false],
    ["two answers", { v: 1, folder: "@", links: [yes, { ...yes, allowed: false }] }, false],
    ["a word for a yes", { v: 1, folder: "@", links: [{ ...yes, allowed: "true" }] }, false],
    ["a doubtful line beside", { v: 1, folder: "@", links: [yes, { from: "../x" }] }, false],
    ["no folder", { v: 1, folder: null, links: [yes] }, false],
    ["a folder that is not a full path", { v: 1, folder: "common", links: [yes] }, false],
    ["a newer format", { v: 2, folder: "@", links: [yes] }, false],
    ["no version", { folder: "@", links: [yes] }, false],
    ["a version that is not a number", { v: true, folder: "@", links: [yes] }, false],
    ["a list", [yes], false],
    ["not JSON", "{ half", false],
  ];
  it.each(cases)("%s", (_, said, allowed) => {
    mkdirSync(dirname(file));
    writeFileSync(file, typeof said === "string" ? said : JSON.stringify(said).replace('"@"', () => JSON.stringify(common)));
    vi.stubEnv("BRAIN_HOME", dirname(file)); // both find the file by themselves
    expect(linkedRoot(harvest)).toBe(allowed ? common : null);
    if (!PYTHON) return;
    const out = execFileSync(PYTHON, ["-c", "import sys; sys.dont_write_bytecode = True; sys.path.insert(0, sys.argv[1]); from links import linked_root; print(linked_root('garden', 'kitchen', 'garden/harvest') or '')", join(import.meta.dirname, "../src/links")], { encoding: "utf8" });
    expect(out.trim()).toBe(allowed ? common : "");
  });
  it.runIf(process.env.CI)("has a Python to compare with", () => expect(PYTHON).toBeTruthy());
});

describe("the routes", () => {
  const declared: DeclaredLink = { ...harvest, fromName: "Jardin", toName: "Cuisine", what: "les récoltes du mois" };
  const HERE = { host: "127.0.0.1:8900", origin: "http://127.0.0.1:8900", "content-type": "application/json" };
  const answers: unknown[] = [];
  const app = (more = {}) => linksRoutes({ app: "garden", links: [declared], root: home, file, env: { HUB_DATA: common }, onAnswer: (l, a) => void answers.push([l.topic, a]), ...more });
  const post = (body: unknown, headers: Record<string, string> = HERE, on = app()) => on.request(`http://127.0.0.1:8900${LINKS_PATH}`, { method: "POST", headers, body: JSON.stringify(body) });
  beforeEach(() => void (answers.length = 0));

  it("tell the exchanges, keep an answer and say it to the app", async () => {
    const got = await app().request(`http://127.0.0.1:8900${LINKS_PATH}`, { headers: HERE });
    expect(await got.json()).toEqual({ ok: true, trouble: null, links: [{ ...declared, state: "asked" }] });
    const res = await post({ ...harvest, allowed: true });
    expect([res.status, (await res.json()).links[0].state, linkedRoot(harvest, file), answers]).toEqual([200, "allowed", common, [["garden/harvest", true]]]);
    expect((await (await post({ ...harvest, allowed: false })).json()).links[0].state).toBe("refused");
  });

  it("take no answer from elsewhere, nor on an exchange the app does not have", async () => {
    const refused = [
      await post({ ...harvest, allowed: true }, { ...HERE, origin: "https://example.org" }),
      await post({ ...harvest, allowed: true }, { ...HERE, "x-forwarded-for": "10.0.0.2" }),
      await post({ ...harvest, allowed: true }, { host: HERE.host, origin: HERE.origin, "content-type": "text/plain" }),
      await post({ ...other, allowed: true }),
      await post({ ...harvest, allowed: "yes" }),
    ];
    expect(refused.map((r) => r.status)).toEqual([403, 403, 403, 400, 400]);
    expect([existsSync(file), answers]).toEqual([false, []]);
    expect(() => app({ app: "market" })).toThrow("not an exchange of market");
  });

  it("say why an answer was not kept, and keep one whose consequence failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const away = await post({ ...harvest, allowed: true }, HERE, app({ env: { HUB_DATA: join(home, "unplugged") } }));
    expect([away.status, await away.json()]).toEqual([409, { ok: false, code: "folder" }]);
    const res = await post({ ...harvest, allowed: true }, HERE, app({ onAnswer: () => { throw new Error("no"); } }));
    expect([res.status, linkState(harvest, file)]).toEqual([200, "allowed"]);
  });
});
