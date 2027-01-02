// The common folder read by an app in Python (src/feeds/feeds.py) and by one in TypeScript (src/feeds/index.ts): of the same
// files, the two must never differ. One Python for every case: each start of it costs more than the reading.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { feedPath, readFeed, type Purpose, type Usage } from "../src/feeds/index.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
const now = new Date("2026-12-24T22:00:00Z"), topic = "marche/cours";
const record = { record_id: "r-1", entity_id: "AAA", source_family: "F10.close", event_time: "2026-12-24T17:00:00Z", available_time: "2026-12-24T17:20:00Z", source: "Exemple", usage: "open", price: 10 };
const feed = (usage: Usage, records: unknown[], more = {}) => ({ v: 1, topic, owner: "etl", written_at: "2026-12-24T21:00:00Z", usage, records: records.map((r) => (r && typeof r === "object" && !Array.isArray(r) ? { ...r, usage } : r)), ...more });
const open = (...records: unknown[]) => ({ open: feed("open", records) });

type Case = [string, { open?: unknown; personal?: unknown }, string[] | string, Purpose?];
const cases: Case[] = [
  ["a good file", open(record), ["AAA"]],
  ["both files", { ...open(record), personal: feed("personal", [{ ...record, entity_id: "BBB" }]) }, ["AAA", "BBB"]],
  ["both files, for a company", { ...open(record), personal: feed("personal", [{ ...record, entity_id: "BBB" }]) }, ["AAA"], "business"],
  ["one file good, the other not", { ...open(record), personal: "{ half" }, ["AAA"]],
  ["a personal record in the open file", { open: feed("open", [], { records: [{ ...record, usage: "personal" }] }) }, []],
  ["a bad record beside a good one", open(record, null, [], { ...record, source: "" }, { ...record, event_time: "hier" }), ["AAA"]],
  ["known before it happened", open({ ...record, available_time: "2026-12-24T16:00:00Z" }), []],
  ["parts of a second", open({ ...record, event_time: "2026-12-24T17:20:00.200Z", available_time: "2026-12-24T17:20:00.100Z" }), []],
  ["a day that does not exist", open({ ...record, event_time: "2026-02-31T17:00:00Z" }), []],
  ["nothing", {}, "missing"],
  ["not JSON", { open: "{ half" }, "invalid"],
  ["a list", { open: [record] }, "invalid"],
  ["no version", { open: feed("open", [record], { v: undefined }) }, "invalid"],
  ["a version that is not a number", { open: feed("open", [record], { v: true }) }, "invalid"],
  ["a newer format", { open: feed("open", [record], { v: 2 }) }, "newer-format"],
  ["another topic", { open: feed("open", [record], { topic: "marche/taux" }) }, "invalid"],
  ["another owner", { open: feed("open", [record], { owner: "garden" }) }, "invalid"],
  ["records that are not a list", { open: feed("open", [], { records: {} }) }, "invalid"],
  ["too old", { open: feed("open", [record], { written_at: "2026-12-22T21:59:59Z" }) }, "stale"],
  ["just young enough", { open: feed("open", [record], { written_at: "2026-12-22T22:00:00Z" }) }, ["AAA"]],
  ["dated ahead", { open: feed("open", [record], { written_at: "2026-12-24T22:05:01Z" }) }, "ahead"],
  ["within the clocks' slack", { open: feed("open", [record], { written_at: "2026-12-24T22:05:00Z" }) }, ["AAA"]],
];

const PYTHON = ["python3", "python"].find((p) => spawnSync(p, ["--version"]).status === 0);
const SCRIPT = `
import datetime as dt, json, sys
from pathlib import Path
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
import feeds
now, out = feeds.instant("2026-12-24T22:00:00Z"), []
for i, business in enumerate(json.loads(sys.argv[3])):
    got = feeds.read_feed(Path(sys.argv[2]) / str(i), "marche/cours", dt.timedelta(hours=48), business=business, now=now)
    out.append(got.why or [r["entity_id"] for r in got.records])
feeds.write_json(feeds.feed_path(Path(sys.argv[2]), "garden", "personal", "garden/harvest"), {"said": "été"})
for bad in (("../x", "open", "a"), ("a", "open", "../x"), ("a", "secret", "a")):
    try: feeds.feed_path(Path("."), *bad); out.append("taken")
    except ValueError: out.append("refused")
feeds.MAX_BYTES = 10
out.append(feeds.read_feed(Path(sys.argv[2]) / "0", "marche/cours", dt.timedelta(hours=48), now=now).why)
print(json.dumps(out))
`;

let root: string, python: (string[] | string)[] | null = null;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "feeds-py-"));
  cases.forEach(([, files], i) => {
    for (const usage of ["open", "personal"] as const) {
      if (files[usage] === undefined) continue;
      const path = feedPath(join(root, String(i)), "etl", usage, topic), said = files[usage];
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, typeof said === "string" ? said : JSON.stringify(said));
    }
  });
  if (PYTHON) python = JSON.parse(execFileSync(PYTHON, ["-c", SCRIPT, join(import.meta.dirname, "../src/feeds"), root, JSON.stringify(cases.map((c) => c[3] === "business"))], { encoding: "utf8" }));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the same files read in TypeScript and in Python", () => {
  it.each(cases.map((c, i) => [c[0], i] as const))("%s", (_, i) => {
    const [, , expected, purpose = "personal"] = cases[i]!;
    const got = readFeed({ root: join(root, String(i)), topic, maxAgeMs: 48 * 3600_000, purpose, now });
    expect(got.ok ? got.records.map((r) => r.entity_id) : got.why).toEqual(expected);
    if (python) expect(python[i]).toEqual(expected);
  });

  it.runIf(PYTHON)("writes a whole file in its place, and refuses a name that leaves the folder or a file too large", () => {
    expect(readFileSync(feedPath(root, "garden", "personal", "garden/harvest"), "utf8")).toBe('{"said": "été"}\n');
    expect(python!.slice(cases.length)).toEqual(["refused", "refused", "refused", "invalid"]);
  });
  it.runIf(process.env.CI)("has a Python to compare with", () => expect(PYTHON).toBeTruthy());
});
