// This repository is public as it is written. These are the shapes that never belong here, whoever they are about: a key, a
// person's folder, a real address, a link to a private page. It knows shapes, not names: reading what you send stays yours.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
/** The end of a line that says so on purpose: an invented folder, in a test. */
const MARK = "public-check:allow";
const SHAPES = {
  "a private key": /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/]{20}/,
  "a token": /\b(?:gh[oprsu]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{50}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{20}|sk-[A-Za-z0-9_-]{30})/,
  "a person's folder": /\b[A-Z]:[\\/]+Users[\\/]+(?!Public\b|<)[\w.-]+|(?<![\w.@~/-])\/(?:home|Users)\/(?!<)[a-z][\w.-]*\//,
  "a real address": /\b[\w.+-]+@(?!users\.noreply\.github\.com\b|(?:[\w-]+\.)*example\.(?:org|com|net)\b|[\w.-]+\.(?:invalid|test|local)\b)[\w-]+(?:\.[\w-]+)*\.(?:com|fr|org|net|eu|io|dev)\b/,
  "a link to a private page": /claude\.ai\/(?:artifact|code|chat|project)\/[\w-]{8}/,
  "a private backlog's id": /\b(?:wi|spec)-(?:brain|debt)-[a-z0-9]/,
};
/** What a line holds that must not be here, or null. */
const found = (line) => (line.includes(MARK) ? null : (Object.entries(SHAPES).find(([, shape]) => shape.test(line))?.[0] ?? null));

test("no key, no person's folder, no real address, no private link in any file", () => {
  const files = execFileSync("git", ["-C", REPO, "ls-files", "-z"], { encoding: "utf8" }).split("\0").filter((f) => f && !f.startsWith("kit/template/ui/vendor/") && !f.endsWith("pnpm-lock.yaml"));
  assert.ok(files.length > 100);
  const said = files.flatMap((f) => readFileSync(join(REPO, f), "utf8").split("\n").flatMap((l, i) => (found(l) ? [`${f}:${i + 1} ${found(l)}`] : [])));
  assert.deepEqual(said, []);
});

test("each shape is seen, and an invented one passes", () => {
  const no = (...parts) => parts.join(""); // in two parts, so that this file passes its own test
  assert.equal(found(no("gh", "p_", "a".repeat(36))), "a token");
  assert.equal(found(no("C:\\Us", "ers\\someone\\x")), "a person's folder");
  assert.equal(found(no("cd /ho", "me/someone/x")), "a person's folder");
  assert.equal(found(no("someone@", "mail.com")), "a real address");
  assert.equal(found(no("https://claude.ai/co", "de/session_0123")), "a link to a private page");
  assert.equal(found(no("wi-br", "ain-x")), "a private backlog's id");
  for (const fine of ["a@example.org", "C:/apps/my-app", "/users/profile", "wi-garden-key", "import x from '@hub/web-kit'"]) assert.equal(found(fine), null, fine); // public-check:allow
});
