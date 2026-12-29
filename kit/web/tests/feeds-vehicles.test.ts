import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { wantsPath, writeFeed, writeWants, type FeedRecord } from "../src/feeds/index.ts";
import { agreed, readVehicles, vehicleRef, VEHICLES } from "../src/feeds/vehicles.ts";

const now = new Date("2026-12-28T12:00:00Z");
const REF = "motorcycle:pond/wren-125-s/2003";
let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "vehicles-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const kg = (name: string, value: unknown, more = {}) => ({ name, value, unit: "kg", status: "published", ...more });
/** A record as Aqueduc writes it, of an invented motorcycle. */
const record = (by: string, values: unknown, more: Record<string, unknown> = {}): FeedRecord => ({
  record_id: `${REF}:${by}/wren@2026-12-01T00:00:00Z`, entity_id: `${REF}:${by}`, source_family: "vehicle.sheet",
  event_time: "2026-12-01T00:00:00Z", available_time: "2026-12-28T06:00:00Z", source: by, usage: "open", ref: REF,
  licence: "Public domain", url: "https://register.example/", kind: "motorcycle", make: "POND", model: "wren-125-s", year: 2003,
  variant: "WREN 125 S", year_from: 2002, year_to: 2004, values, ...more,
});
const write = (...records: FeedRecord[]) => writeFeed({ root, topic: VEHICLES, records, now });
const read = (more = {}) => {
  const got = readVehicles({ root, maxAgeMs: 24 * 3600_000, now, ...more });
  if (!got.ok) throw new Error(got.why);
  return got.sheets;
};

describe("the sheets of vehicles", () => {
  it("gives every value with its source, those that disagree together", () => {
    write(record("a", [kg("mass_empty", 106, { count: 12, note: "as registered" })]), record("b", [kg("mass_empty", 110), kg("mass_ready", 117, { status: "computed" })]));
    const sheet = read().get(REF)!;
    expect(sheet.values.mass_empty!.map((v) => [v.value, v.source, v.count])).toEqual([[106, "a", 12], [110, "b", undefined]]);
    expect(sheet.values.mass_empty![0]).toEqual({
      value: 106, unit: "kg", status: "published", note: "as registered", count: 12, variant: "WREN 125 S", yearFrom: 2002, yearTo: 2004,
      source: "a", licence: "Public domain", url: "https://register.example/", eventTime: "2026-12-01T00:00:00Z", readAt: "2026-12-28T06:00:00Z",
    });
    expect([sheet.make, sheet.year, sheet.variants]).toEqual(["POND", 2003, ["WREN 125 S"]]);
    expect(sheet.values.torque).toBeUndefined();
    expect(agreed(sheet.values.mass_empty)).toBeNull();
    expect(agreed(sheet.values.mass_ready)?.value).toBe(117);
    expect(agreed(sheet.values.torque)).toBeNull();
  });
  it("does not agree on two values that mean something else", () => {
    write(record("a", [kg("co2", 100, { note: "NEDC" })]), record("b", [kg("co2", 100, { note: "WLTP" })]));
    expect(agreed(read().get(REF)!.values.co2)).toBeNull();
  });
  it("keeps the versions asked for", () => {
    write(record("a", [kg("mass_empty", 106)]), record("a", [kg("mass_empty", 99)], { variant: "WREN 125 S 25KW" }));
    expect(read({ variant: (n: string) => !n.includes("25KW") }).get(REF)!.values.mass_empty!.map((v) => v.value)).toEqual([106]);
  });
  it("leaves out what is not a value, and a name is only a key", () => {
    write(record("a", [kg("mass_empty", null), kg("mass_empty", [], {}), kg("mass_empty", 1, { status: "guessed" }), "x", null, kg("ratios", [3, 2.1]), kg("__proto__", 5)],
      { url: "javascript:alert(1)" }), record("b", "none"), { ...record("c", [kg("mass_empty", 1)]), ref: undefined });
    const sheet = read().get(REF)!;
    expect(Object.keys(sheet.values).sort()).toEqual(["__proto__", "ratios"]);
    expect(sheet.values.ratios![0]).toMatchObject({ value: [3, 2.1], url: "" });
    expect(({} as Record<string, unknown>).value).toBeUndefined();
  });
  it("says why there is none", () => {
    expect(readVehicles({ root, maxAgeMs: 1, now })).toMatchObject({ ok: false, why: "missing" });
    expect(readVehicles({ root: null, maxAgeMs: 1, now })).toMatchObject({ ok: false, why: "no-root" });
  });
});

describe("a vehicle's reference", () => {
  it("is what Aqueduc reads", () => {
    const ref = vehicleRef({ kind: "motorcycle", make: "Pond", model: "Wren 125 S", year: 2003 });
    expect(ref).toBe(REF);
    expect(vehicleRef({ kind: "car", make: "Étang & Cie", model: "Héron 2.0", year: 2007, powerKw: 95.6 })).toBe("car:etang-cie/heron-2.0/2007/96kW");
    writeWants(root, "garden", VEHICLES, [ref], now);
    expect(JSON.parse(readFileSync(wantsPath(root, "garden", VEHICLES), "utf8")).refs).toEqual([REF]);
  });
  it.each([{ make: "" }, { model: "日本" }, { year: 3 }, { powerKw: 0 }, { model: "a".repeat(80) }, { kind: "sledge" as never }])("refuses %o", (wrong) => {
    expect(() => vehicleRef({ kind: "car", make: "Pond", model: "Heron", year: 2007, ...wrong })).toThrow("feeds:");
  });
});
