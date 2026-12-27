// Makes the finished app of docs/getting-started.md, to run it or to compare yours with it. It is made from the guide
// itself, so the two never differ.
//
//   node example.mjs ../books-example
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createApp, Refused } from "./create.mjs";

const GUIDE = join(dirname(fileURLToPath(import.meta.url)), "docs", "getting-started.md");

/**
 * Applies the guide's blocks to an app: « new » writes a file, « after » finds the block's first line in one and adds the
 * others below it, « swap » puts the block's second line in place of the first, wherever it is in a line.
 */
export function followGuide(root) {
  const guide = readFileSync(GUIDE, "utf8").replaceAll("\r\n", "\n");
  const steps = [...guide.matchAll(/<!-- (new|after|swap): (\S+) -->\n```\w*\n([\s\S]*?)```/g)];
  for (const [, how, path, block] of steps) {
    const file = join(root, path);
    if (how === "new") {
      assert.equal(existsSync(file), false, `${path} is there already`);
      writeFileSync(file, block);
      continue;
    }
    const text = readFileSync(file, "utf8");
    const [anchor, ...added] = block.trimEnd().split("\n");
    assert.equal(text.split(anchor).length, 2, `« ${anchor} » must be once in ${path}`);
    writeFileSync(file, text.replace(anchor, () => (how === "swap" ? added : [anchor, ...added]).join("\n")));
  }
  return steps.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw new Refused("usage: node example.mjs <new folder>");
    const root = createApp({ id: "books", folder: process.argv[2], name: "Books" });
    followGuide(root);
    console.log(`${root} is ready. In that folder: pnpm install, then pnpm start.`);
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    console.error(e.message);
    process.exitCode = 2;
  }
}
