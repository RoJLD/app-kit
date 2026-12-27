// Nothing personal in the app's files (one of the kit's common tests): no key or token, no file of keys, no personal
// mail address, no path of a person's home folder, in any text file git tracks. It runs in a private repository too,
// long before the app is opened. Shapes only (@hub/web-kit/testing/personal): the names that must not leave a private
// repository are checked at the door of a public one. It reads today's files, not the history, and is no proof.
//
// What has to stay: a line says why, with `personal:allow` (the whole line is then left alone); a file that cannot
// carry a comment, or that is named like a key and is none (a public certificate), goes in ALLOW below, with its reason.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { personal, trackedText } from "@hub/web-kit/testing/personal";

/** Files a person has read and that stay as they are: their path, and why. */
const ALLOW: Record<string, string> = {};

const files = trackedText(join(dirname(fileURLToPath(import.meta.url)), ".."));

// Skipped, by name, where the app's folder is in no git repository (copied without it): git has no list to give.
it.skipIf(files === null)("no file git tracks holds a key, a token, a personal mail address or the path of a home folder", () => {
  expect(personal(files ?? {}, { allow: Object.keys(ALLOW) })).toEqual([]);
});
