// A migration that went out never changes (one of the kit's common tests). An installed store keeps the names of the
// migrations it ran, not their text: a change to one of them reaches a new store and never an installed one. The kit
// compares with the last release's tag or, without one, with the default branch where this work left it
// (@hub/web-kit/testing/migrations); it reads git and runs nothing.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { releasedMigrations } from "@hub/web-kit/testing/migrations";

const released = releasedMigrations(join(dirname(fileURLToPath(import.meta.url)), ".."));

// Skipped, by name, where neither can be told (a CI's default, shallow checkout) and when nothing changed since.
it.skipIf(released === null)("no migration that went out was changed or removed, and the new ones come after them", () => {
  expect(released?.problems).toEqual([]);
});
