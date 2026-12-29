import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFeed, type FeedRecord } from "../src/feeds/index.ts";
import { COLLECTED_MAX_BYTES, ended, readCollected, readPages, type PageRecord } from "../src/feeds/pages.ts";
import { tryLink } from "../src/testing.ts";

const now = new Date("2026-12-28T12:00:00Z");
const DAY = 24 * 3600_000;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "pages-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A record as Aqueduc writes it (`aqueduc site run`), of an invented site. */
const page = (body: string, more: Record<string, unknown> = {}): PageRecord => ({
  record_id: `web:docs:${sha(body).slice(0, 16)}@2026-12-28T06:00:00Z`, entity_id: `web:docs:${sha(body).slice(0, 16)}`,
  source_family: "web.page", event_time: "2026-12-28T06:00:00Z", available_time: "2026-12-28T06:00:00Z", source: "Exemple",
  usage: "personal", url: "https://docs.example/guide/", type: "text/html", sha256: sha(body), size: body.length,
  basis: "agreement", until: "2026-12-28", title: "Guide", rows: [{ part: "Bolt", value: "10 Nm" }], ...more,
});
const put = (body: string, usage = "personal", name = sha(body)) => {
  mkdirSync(join(root, "etl/files", usage), { recursive: true });
  writeFileSync(join(root, "etl/files", usage, name), body);
};
const write = (records: FeedRecord[]) => writeFeed({ root, topic: "web/docs", records, now });
const read = (more = {}) => readPages({ root, site: "docs", maxAgeMs: DAY, now, ...more });

describe("the pages collected on a site", () => {
  it("gives each page with its values, its basis and its file", () => {
    put("<h1>a");
    write([page("<h1>a")]);
    const got = read();
    if (!got.ok) throw new Error(got.why);
    expect(got.records.map((r) => [r.url, r.basis, r.rows])).toEqual([["https://docs.example/guide/", "agreement", [{ part: "Bolt", value: "10 Nm" }]]]);
    expect(readCollected({ root, record: got.records[0]!, now })).toEqual({ ok: true, bytes: Buffer.from("<h1>a") });
  });
  it("leaves out a page after its last day, and does not open its file", () => {
    put("a");
    write([page("a"), page("b", { basis: "own-content", until: undefined })]);
    const next = new Date(now.getTime() + DAY / 2);
    expect(read({ now: next })).toMatchObject({ ok: true, ended: 1, records: [{ basis: "own-content" }] });
    expect(readCollected({ root, record: page("a"), now: next })).toEqual({ ok: false, why: "ended" });
    for (const until of ["soon", 3, "2026-12-27"]) expect(ended({ until }, now)).toBe(true);
    for (const until of [undefined, null, "2026-12-28"]) expect(ended({ until }, now)).toBe(false);
  });
  it("takes an agreement that says no last day as ended", () => {
    put("a");
    const endless = page("a", { until: undefined });
    write([endless]);
    expect(read()).toMatchObject({ ok: true, ended: 1, records: [] });
    expect(readCollected({ root, record: endless, now })).toEqual({ ok: false, why: "ended" });
  });
  it("leaves out a record that is not a page, or does not say by what right it was read", () => {
    write([page("a", { basis: "it was on the web" }), page("b", { sha256: "../../x" }), page("c", { url: 3 }), page("d")]);
    expect(read()).toMatchObject({ ok: true, ended: 0, records: [{ sha256: sha("d") }] });
  });
  it("never gives a company what an agreement gave to a person", () => {
    write([page("a"), page("b", { usage: "open", basis: "open-licence", until: undefined })]);
    expect(read({ purpose: "business" })).toMatchObject({ ok: true, records: [{ basis: "open-licence" }] });
  });
  it("says why there is none, and refuses a name that leaves the folder", () => {
    expect(read()).toMatchObject({ ok: false, why: "missing" });
    expect(read({ root: null })).toMatchObject({ ok: false, why: "no-root" });
    for (const site of ["../x", "a/b", "https://docs.example", ""]) expect(() => read({ site })).toThrow("not a site's name");
  });
});

describe("a collected file", () => {
  it("is refused when it is not the one the record names", () => {
    const of = (record: PageRecord, at: string | null = root) => readCollected({ root: at, record, now });
    expect(of(page("a"), null)).toEqual({ ok: false, why: "no-root" });
    expect(of(page("a"))).toEqual({ ok: false, why: "missing" });
    put("other", "personal", sha("a"));
    expect(of(page("a"))).toEqual({ ok: false, why: "changed" });
    expect(of(page("a", { sha256: "../../../secret" }))).toEqual({ ok: false, why: "invalid" });
    expect(of(page("a", { usage: "quarantine" }))).toEqual({ ok: false, why: "invalid" });
    put("b");
    for (const basis of [undefined, "it was on the web"]) expect(of(page("b", { basis }))).toEqual({ ok: false, why: "invalid" });
    mkdirSync(join(root, "etl/files/personal", sha("folder")));
    expect(of(page("folder"))).toEqual({ ok: false, why: "invalid" });
    if (tryLink(join(root, "etl/files/personal", sha("a")), join(root, "etl/files/personal", sha("link"))))
      expect(of(page("link"))).toEqual({ ok: false, why: "invalid" });
  });
  it("is not read past its largest size", () => {
    put("x".repeat(COLLECTED_MAX_BYTES + 1), "personal", sha("big"));
    expect(readCollected({ root, record: page("big"), now })).toEqual({ ok: false, why: "too-large" });
  });
});
