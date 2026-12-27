// What an app receives (this package's files and their stamp, written by kit-update) is committed there under the brain's
// secret guard. It takes a quoted text under a password's name for a password, and, in the stamp, a file named after a
// token, with its fingerprint, for a token. A public address or a file needs another name.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => /\.\w+$/.test(f));
const QUOTED = /(?:passw(?:or)?d|passphrase|pwd)\w*\s*[:=]\s*([`'"])[^\s`'"]{6,}\1/i;
const FILE = /(?:api[_-]?key|secret|token|passw(?:or)?d|pwd|private[_-]?key|access[_-]?key)[\w.-]*$/i;

it("gives no quoted text a password's name", () => {
  expect(QUOTED.test(["const APP_PASS", 'WORDS = "https://example.org/page";'].join(""))).toBe(true);
  expect(files.flatMap((f) => readFileSync(join(SRC, f), "utf8").split("\n").flatMap((line, i) => (QUOTED.test(line) ? [`${f}:${i + 1}`] : [])))).toEqual([]);
});

it("names no file so that its line in the stamp looks like a secret", () => {
  expect(FILE.test("accounts/token.ts")).toBe(true);
  expect(files.filter((f) => FILE.test(f))).toEqual([]);
});
