// The kit's copy is the one that was taken (the first of the kit's common tests): the files of vendor/hub-web-kit
// against the stamp the hub wrote beside them (hub.ps1 kit-update). The kit's own tests ran on these files at its
// release; they hold here only while nobody changed a file by hand. A change goes to the kit first, then comes back
// by kit-update.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const COPY = join(dirname(fileURLToPath(import.meta.url)), "..", "vendor", "hub-web-kit");
const STAMP = "hub-web-kit.stamp.json";
type Stamp = { stamp_version: number; package: string; version: string; hash: string; files: Record<string, string> };
// Without the copy or its stamp there is nothing to compare: said by the first test, by name, the others then skipped.
const stamp = existsSync(join(COPY, STAMP)) ? (JSON.parse(readFileSync(join(COPY, STAMP), "utf8")) as Stamp) : null;

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
/** A file's print as the hub takes it: its text with Windows' line ends read as Unix's, so a checkout's are no edit. */
const print = (file: string) => sha256(readFileSync(join(COPY, file)).toString("utf8").replaceAll("\r\n", "\n"));
/** The copy's files, with / on every system, the stamp left out. A link counts as a file: one put there is an addition. */
const held = stamp === null ? [] : readdirSync(COPY, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() || e.isSymbolicLink())
  .map((e) => join(e.parentPath, e.name).slice(COPY.length + 1).replaceAll("\\", "/")).filter((f) => f !== STAMP);

describe("the kit's copy", () => {
  it("is there, with the stamp of the package it is", () => {
    expect(stamp, `no ${STAMP} in vendor/hub-web-kit: hub.ps1 kit-update writes the copy and its stamp`).not.toBeNull();
    expect([stamp!.stamp_version, stamp!.package]).toEqual([1, "@hub/web-kit"]);
    expect((JSON.parse(readFileSync(join(COPY, "package.json"), "utf8")) as { version: string }).version).toBe(stamp!.version);
  });

  it.skipIf(stamp === null)("holds every file of its stamp and no other", () => {
    const listed = Object.keys(stamp!.files);
    expect({ missing: listed.filter((f) => !held.includes(f)), added: held.filter((f) => !listed.includes(f)) }).toEqual({ missing: [], added: [] });
  });

  it.skipIf(stamp === null)("holds each file as it was taken: a change goes to the kit first, then kit-update", () => {
    expect(held.filter((f) => f in stamp!.files && print(f) !== stamp!.files[f])).toEqual([]);
  });

  // This shows a stamp rewritten in part. One rewritten whole, each file's print and its own, passes: a print is no
  // signature, and the test is there for a change made by mistake, not for one made to deceive.
  it.skipIf(stamp === null)("has a stamp whose own print is that of the files it lists", () => {
    // The paths in the order of their code units, as the hub sorts them (ordinal), one line each.
    const lines = Object.keys(stamp!.files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((f) => `${f}\t${stamp!.files[f]}\n`).join("");
    expect(`sha256-${sha256(lines)}`).toBe(stamp!.hash);
  });
});
