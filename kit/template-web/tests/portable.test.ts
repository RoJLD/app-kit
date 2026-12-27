// The tests hold on Windows and on Linux (the second of the kit's common tests): the CI runs them on
// ubuntu-latest, the hub's local runner on the owner's PC, which is Windows. This reads the tests' sources for the forms
// that hold on one system only; the kit names what to use instead (@hub/web-kit/testing: PYTHON, tryLink,
// HAS_FILE_MODES, filesUnder). A line that has to stay says why after `// portable:`. It reads lines: it finds these
// forms where they are written plainly, and proves nothing of a test it does not name.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { filesUnder, unportable } from "@hub/web-kit/testing";

const TESTS = dirname(fileURLToPath(import.meta.url));

it("the tests ask the same thing on Windows and on Linux", () => {
  const sources: Record<string, string> = {}, unread: string[] = [];
  for (const f of filesUnder(TESTS).filter((name) => /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(name))) {
    // A link that leads nowhere, or to a folder, is named and not read: it must not stop the others being read.
    try { sources[`tests/${f}`] = readFileSync(join(TESTS, f), "utf8"); } catch { unread.push(`tests/${f}: cannot be read`); }
  }
  expect([...unread, ...unportable(sources)]).toEqual([]);
});
