// A workflow runs the code its `uses:` names, with this repository's rights. A tag can be moved to other code by whoever
// holds the action's repository; a commit cannot. Dependabot raises both, the commit and the version said beside it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

test("every action, here and in a new app, is named by its commit, its version beside it", () => {
  const files = execFileSync("git", ["-C", REPO, "ls-files", "-z"], { encoding: "utf8" }).split("\0").filter((f) => /\.github\/workflows\/.*\.ya?ml$/.test(f));
  const uses = files.flatMap((f) => readFileSync(join(REPO, f), "utf8").split("\n").filter((l) => /^\s*(- )?uses:/.test(l)).map((l) => `${f}: ${l.trim()}`));
  assert.ok(uses.length >= 10);
  assert.deepEqual(uses.filter((l) => !/uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/.test(l)), []);
});

test("the kit says its version, which an app writes beside what it took", () => {
  assert.match(readFileSync(join(REPO, "kit", "VERSION"), "utf8"), /^\d+\.\d+\.\d+\n$/);
});
