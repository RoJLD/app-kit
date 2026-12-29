// The page's records as one classic script, for a page without modules (a Claude artifact, a single HTML file):
//   node kit/web/scripts/page-bundle.mjs <folder>
// writes there records.global.js, every place, and records.local.global.js, without the artifact's database: a page that
// must keep its data in this browser alone carries no call to a shared one, and publishing it asks for none. Both add
// HubRecords to the page. files.global.js adds HubFiles, an artifact's files and the photo made small. devkit.local.js is the devkit for the same page: its reviews go to the clipboard.
//   node kit/web/scripts/page-bundle.mjs --kit
// writes the three bundles into src/client, where an app of the hub serves them (/kit/records.global.js...): a page made an
// app by hub.ps1 promote takes them in the place of its copy (ADR-2026-12-26-kept-page-base). To run after a change of
// records.js, files.js, pictures.js, outbox.js or reads.js: tests/page-bundle.test.ts says when it was not.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const client = join(dirname(fileURLToPath(import.meta.url)), "../src/client");
const { version } = JSON.parse(readFileSync(join(client, "../../package.json"), "utf8"));

/** The three bundles: their file, and what each gives to the page. */
export const BUNDLES = {
  "records.global.js": 'export * from "./records.js";',
  "files.global.js": 'export { artifactFiles, createFiles, FilesError, memoryFiles, refsIn } from "./files.js"; export { PictureError, smallPicture } from "./pictures.js";',
  "records.local.global.js": 'export { createRecords, isListName, isRecordId, localPlace, memoryPlace } from "./records.js";',
};

/** The devkit without its way to the artifact's database. */
export function localDevkit() {
  const text = readFileSync(join(client, "../../../template/devkit/devkit.js"), "utf8");
  const way = /const artifactReviews = async \(\) => \{[\s\S]*?\n {2}\};/;
  if (!way.test(text)) throw new Error("devkit.js: artifactReviews is not where it was");
  return text.replace(way, "const artifactReviews = async () => null;");
}

/**
 * One bundle's text. `served`: the kit's own file, whose first line names no version (it would change at each one).
 * @param {keyof typeof BUNDLES} file @param {{ served?: boolean }} [options]
 */
export async function bundle(file, { served = false } = {}) {
  const made = await build({
    stdin: { contents: BUNDLES[file], resolveDir: client },
    // (esbuild names each file from the folder it runs in: the same text wherever this is called from)
    absWorkingDir: client,
    bundle: true, format: "iife", globalName: file.startsWith("files") ? "HubFiles" : "HubRecords", charset: "utf8", write: false, logLevel: "silent",
    banner: { js: `${served ? "// @ts-nocheck\n" : ""}/* @hub/web-kit${served ? "" : ` ${version}`}, client/${file.split(".")[0]}.js (hub kit/web/scripts/page-bundle.mjs): generated, fix the kit instead. */` },
  });
  return /** @type {{ text: string }} */ (made.outputFiles[0]).text;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2];
  if (!folder) {
    console.error("usage: node kit/web/scripts/page-bundle.mjs <folder>");
    process.exit(2);
  }
  const served = folder === "--kit";
  const to = served ? client : folder;
  mkdirSync(to, { recursive: true });
  for (const file of /** @type {(keyof typeof BUNDLES)[]} */ (Object.keys(BUNDLES))) {
    writeFileSync(join(to, file), await bundle(file, { served }));
    console.log(join(to, file));
  }
  if (!served) {
    writeFileSync(join(to, "devkit.local.js"), localDevkit());
    console.log(join(to, "devkit.local.js"));
  }
}
