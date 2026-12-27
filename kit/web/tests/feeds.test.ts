import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collect, collectMode, dataRoot, FEED_MAX_BYTES, feedPath, readFeed, recordFault, wantsPath, writeFeed, writeWants, type FeedRecord, type Usage } from "../src/feeds/index.ts";
// The contracts' own validator: what the kit writes is what the schema says, for the readers in other languages.
// By its address: plain JavaScript of another folder, outside this one's types.
const CONTRACTS = join(import.meta.dirname, "../../../contracts");
const { assertSupported, validate } = (await import(pathToFileURL(join(CONTRACTS, "tools/schema.mjs")).href)) as {
  assertSupported(schema: unknown): unknown;
  validate(schema: unknown, value: unknown): unknown[];
};

const HOUR = 3600_000;
const now = new Date("2026-12-24T22:00:00Z");
const topic = "marche/cours";
let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "feeds-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const record = (entity_id: string, usage: Usage, more: Record<string, unknown> = {}): FeedRecord => ({
  record_id: `r-${entity_id}`, entity_id, source_family: "F10.close", event_time: "2026-12-24T17:00:00Z",
  available_time: "2026-12-24T17:20:00Z", source: "Exemple", usage, price: 10, currency: "EUR", ...more,
});
const read = (more: Partial<Parameters<typeof readFeed>[0]> = {}) => readFeed({ root, topic, maxAgeMs: 24 * HOUR, now, ...more });
const ids = (r: ReturnType<typeof readFeed>) => (r.ok ? r.records.map((x) => x.entity_id) : r.why);
/** A file put there by hand, as another program would. */
const put = (usage: Usage, value: unknown) => {
  const path = feedPath(root, "etl", usage, topic);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
};
const feed = (usage: Usage, records: unknown[], more = {}) => ({ v: 1, topic, owner: "etl", written_at: now.toISOString(), usage, records, ...more });

describe("the common folder", () => {
  it("is where HUB_DATA says, or nowhere", () => {
    expect(dataRoot({})).toBeNull();
    expect(dataRoot({ HUB_DATA: " " })).toBeNull();
    expect(dataRoot({ HUB_DATA: root })).toBe(root);
    expect(() => dataRoot({ HUB_DATA: "data" })).toThrow("full path");
  });
  it("refuses a name that leaves it", () => {
    for (const bad of ["../x", "/x", "a//b", "a/../b", "A", ""]) expect(() => feedPath(root, "etl", "open", bad)).toThrow("not a topic");
    expect(() => feedPath(root, "../radar", "open", topic)).toThrow("not an owner");
  });
});

describe("writing and reading a feed", () => {
  it("keeps the open and the personal records in two files, each as the contract says", () => {
    writeFeed({ root, topic, records: [record("EUR/USD", "open"), record("AAA", "personal")], now });
    const schema = assertSupported(JSON.parse(readFileSync(join(CONTRACTS, "schemas/feed-1.schema.json"), "utf8")));
    for (const [usage, id] of [["open", "EUR/USD"], ["personal", "AAA"]] as const) {
      const path = feedPath(root, "etl", usage, topic);
      const written = JSON.parse(readFileSync(path, "utf8"));
      expect(validate(schema, written)).toEqual([]);
      expect(written.records.map((r: FeedRecord) => r.entity_id)).toEqual([id]);
      expect(readdirSync(dirname(path))).toEqual(["cours.json"]);
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    expect(ids(read())).toEqual(["EUR/USD", "AAA"]);
  });
  it("never gives a personal record to a company, whichever file holds it", () => {
    writeFeed({ root, topic, records: [record("AAA", "personal")], now });
    expect(ids(read({ purpose: "business" }))).toEqual([]);
    rmSync(feedPath(root, "etl", "open", topic));
    expect(ids(read({ purpose: "business" }))).toBe("missing");
    const { usage: _, ...silent } = record("BBB", "open");
    put("open", feed("open", [record("AAA", "personal"), silent, record("CCC", "open")]));
    expect(ids(read({ purpose: "business" }))).toEqual(["CCC"]);
  });
  it("takes a record that does not say its usage as personal", () => {
    const { usage: _, ...silent } = record("AAA", "open");
    writeFeed({ root, topic, records: [silent as FeedRecord], now });
    expect(ids(read({ purpose: "business" }))).toEqual([]);
    expect(ids(read())).toEqual(["AAA"]);
  });
  it("takes a withdrawn record out of both files", () => {
    writeFeed({ root, topic, records: [record("AAA", "open")], now });
    writeFeed({ root, topic, records: [], now });
    expect(ids(read())).toEqual([]);
  });
  it("writes nothing when one record is bad", () => {
    expect(() => writeFeed({ root, topic, records: [record("AAA", "open"), record("BBB", "open", { available_time: "2026-12-24T16:00:00Z" })], now })).toThrow("record 1: available_time is before event_time");
    expect(ids(read())).toBe("missing");
  });
  it("says why a feed is not used", () => {
    expect(ids(read({ root: null }))).toBe("no-root");
    expect(ids(read())).toBe("missing");
    writeFeed({ root, topic, records: [record("AAA", "personal")], now });
    expect(ids(read({ now: new Date(now.getTime() + 24 * HOUR) }))).toEqual(["AAA"]);
    expect(ids(read({ now: new Date(now.getTime() + 24 * HOUR + 1) }))).toBe("stale");
    expect(ids(read({ now: new Date(now.getTime() - HOUR) }))).toBe("ahead");
    rmSync(feedPath(root, "etl", "open", topic));
    for (const [value, why] of [
      [feed("personal", [], { v: 2 }), "newer-format"], ["{", "invalid"], ["[]", "invalid"], [feed("personal", [], { v: "1" }), "invalid"],
      [feed("open", []), "invalid"], [feed("personal", [], { topic: "marche/autre" }), "invalid"], [feed("personal", [], { owner: "radar" }), "invalid"],
      [feed("personal", [], { written_at: "hier" }), "invalid"], [" ".repeat(FEED_MAX_BYTES + 1), "invalid"],
    ] as const) {
      put("personal", value);
      expect(ids(read())).toBe(why);
    }
  });
  it("uses the file that is good when the other is not, and leaves a bad record out", () => {
    put("open", "{");
    put("personal", feed("personal", [record("AAA", "personal"), { entity_id: "BBB" }, null]));
    expect(ids(read())).toEqual(["AAA"]);
  });
  it("agrees with the contract's examples", () => {
    const schema = JSON.parse(readFileSync(join(CONTRACTS, "schemas/feed-1.schema.json"), "utf8"));
    const examples = (kind: string) => readdirSync(join(CONTRACTS, "fixtures/feeds", kind)).map((f) => JSON.parse(readFileSync(join(CONTRACTS, "fixtures/feeds", kind, f), "utf8")));
    for (const ok of examples("valid")) {
      expect(validate(schema, ok)).toEqual([]);
      put(ok.usage, ok);
      rmSync(feedPath(root, "etl", ok.usage === "open" ? "personal" : "open", topic), { force: true });
      expect(ids(read())).toHaveLength(ok.records.length);
      rmSync(feedPath(root, "etl", ok.usage, topic));
    }
    for (const bad of examples("invalid")) {
      expect(validate(schema, bad)).not.toEqual([]);
      put("open", bad);
      const r = read({ purpose: "business" });
      expect(r.ok ? r.records : []).toEqual([]);
    }
  });
  it("names a record's fault", () => {
    expect(recordFault(record("A", "open"))).toBeNull();
    expect(recordFault(3)).toBe("a record is an object");
    expect(recordFault(record("", "open"))).toBe("entity_id is missing");
    expect(recordFault(record("A", "open", { event_time: "2026-12-24" }))).toBe("event_time is not an instant in UTC");
  });
});

describe("the app's setting", () => {
  it("is the app's own collection unless it says delegated", () => {
    expect([undefined, null, "", "own", " delegated "].map(collectMode)).toEqual(["own", "own", "own", "own", "delegated"]);
    expect(() => collectMode("etl")).toThrow('"own" or "delegated"');
  });
  const own = vi.fn(async (keys: string[]) => new Map(keys.map((k) => [k, 1])));
  const run = (mode: "own" | "delegated", keys: string[], r = () => read()) =>
    collect<number>({ mode, keys, read: r, keyOf: (x) => x.entity_id, valueOf: (x) => (typeof x.price === "number" ? x.price : null), own });
  beforeEach(() => void own.mockClear());

  it("own: the feed is not even read", async () => {
    const r = vi.fn(() => read());
    const got = await run("own", ["AAA"], r);
    expect(r).not.toHaveBeenCalled();
    expect(got).toEqual({ items: new Map([["AAA", { by: "own", value: 1 }]]), fallback: null });
  });
  it("delegated: the app collects nothing itself while the ETL answers", async () => {
    writeFeed({ root, topic, records: [record("AAA", "personal")], now });
    expect(await run("delegated", ["AAA", "AAA"])).toEqual({ items: new Map([["AAA", { by: "etl", value: 10 }]]), fallback: null });
    expect(own).not.toHaveBeenCalled();
  });
  it("delegated: the app collects what the feed lacks, and that alone", async () => {
    writeFeed({ root, topic, records: [record("AAA", "personal"), record("CCC", "personal", { price: "?" })], now });
    const got = await run("delegated", ["AAA", "BBB", "CCC"]);
    expect(own.mock.calls).toEqual([[["BBB", "CCC"]]]);
    expect(got.items.get("AAA")?.by).toBe("etl");
    expect(got.fallback).toMatchObject({ why: "item-missing", keys: ["BBB", "CCC"] });
  });
  it("delegated: the app works with the ETL stopped, and says so", async () => {
    const got = await run("delegated", ["AAA"]);
    expect(got.items).toEqual(new Map([["AAA", { by: "own", value: 1 }]]));
    expect(got.fallback).toMatchObject({ why: "missing", keys: ["AAA"] });
  });
  it("takes the latest fact, and its latest correction", async () => {
    const at = (event_time: string, available_time: string, price: number) => record("AAA", "personal", { event_time, available_time, price });
    writeFeed({ root, topic, now, records: [
      at("2026-12-23T17:00:00Z", "2026-12-24T19:00:00Z", 1), at("2026-12-24T17:00:00Z", "2026-12-24T18:00:00Z", 3), at("2026-12-24T17:00:00Z", "2026-12-24T17:20:00Z", 2),
    ] });
    expect((await run("delegated", ["AAA"])).items.get("AAA")?.value).toBe(3);
  });
  it("asks for nothing when nothing is wanted", async () => {
    expect((await run("delegated", [])).items.size).toBe(0);
    expect(own).not.toHaveBeenCalled();
  });
});

describe("what an app wants collected", () => {
  it("is a list of references in the app's own folder", () => {
    writeWants(root, "patrimoine", topic, ["BBB", "AAA", "BBB"], now);
    expect(JSON.parse(readFileSync(wantsPath(root, "patrimoine", topic), "utf8"))).toEqual({ v: 1, app: "patrimoine", topic, written_at: now.toISOString(), data_class: "private", refs: ["AAA", "BBB"] });
    expect(() => writeWants(root, "patrimoine", topic, [" "], now)).toThrow("1 to 2000");
  });
});
