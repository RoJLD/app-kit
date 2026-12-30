#!/usr/bin/env node
// Makes an app from the kit, or brings the kit's shared code into an app it made. Node's own modules and the kit's: it runs
// before anything is installed, on Windows, macOS and Linux.
//
//   node create.mjs <id> [folder] [--name "My app"] [--port 8820] [--template web|service] [--colour "#b4532a"]
//   node create.mjs --update <app folder>
//
// It writes only in the folder it is given, which must be empty or not there yet. It asks nothing of the network.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { dress, lookOf, LookRefused } from "./kit/web/src/look/look.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const KIT = join(HERE, "kit");
const VENDOR = "vendor/hub-web-kit";
const STAMP = "hub-web-kit.stamp.json";
const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const USAGE = 'node create.mjs <id> [folder] [--name "My app"] [--port 8820] [--template web|service] [--colour "#b4532a"]\n       node create.mjs --update <app folder>';

export class Refused extends Error {}

const under = (dir, rel = "") =>
  readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const path = rel ? `${rel}/${e.name}` : e.name;
    return e.isDirectory() ? under(dir, path) : [path];
  });

function put(root, path, bytes) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

/** A text's hash, CRLF read as LF, so that a checkout under Windows gives the same one. */
const hashOf = (bytes) => createHash("sha256").update(bytes.toString("utf8").replaceAll("\r\n", "\n")).digest("hex");

/** The shared code as an app holds it: its files by path, and the stamp that says what they were. */
function sharedCode() {
  const web = join(KIT, "web");
  const pkg = JSON.parse(readFileSync(join(web, "package.json"), "utf8"));
  // The kit's licence asks that its text follows its code: in the stamp too, as an app's test refuses a file the stamp does not list.
  const names = ["LICENSE", "package.json", ...pkg.files.flatMap((f) => (statSync(join(web, f)).isDirectory() ? under(web, f).map((p) => p) : [f]))].sort();
  const files = new Map(names.map((n) => [n, readFileSync(n === "LICENSE" ? join(HERE, n) : join(web, n))]));
  const hashes = Object.fromEntries(names.map((n) => [n, hashOf(files.get(n))]));
  const stamp = {
    stamp_version: 1,
    package: pkg.name,
    version: pkg.version,
    kit_version: kitVersion(),
    hash: `sha256-${hashOf(Buffer.from(names.map((n) => `${n}\t${hashes[n]}\n`).join("")))}`,
    files: hashes,
    note: "Written by the kit's create.mjs from kit/web. Do not edit this folder: change the kit, then create.mjs --update.",
  };
  return { files, stamp, version: pkg.version };
}

const kitVersion = () => readFileSync(join(KIT, "VERSION"), "utf8").trim();

function writeShared(root, { files, stamp }) {
  const vendor = join(root, VENDOR);
  rmSync(vendor, { recursive: true, force: true });
  for (const [path, bytes] of files) put(vendor, path, bytes);
  put(vendor, STAMP, `${JSON.stringify({ ...stamp, files: { ...stamp.files } }, null, 2)}\n`);
}

const README = ({ id, name, port, web }) => `# ${name}

Made from the app kit. ${web ? "A page, its server and its store on this computer." : "A server with no page."}

\`\`\`
pnpm install
pnpm start          # http://127.0.0.1:${port}/
\`\`\`

| Where | What |
|---|---|
| \`src/app.ts\` | the routes, under \`/api/\`: start here |
${web ? "| `web/` | the page: `index.html`, `app.js`, `look.css` |\n| `migrations/` | the store's SQL, applied in name order at each start |\n" : ""}| \`tests/\` | \`pnpm test\`; \`pnpm lint\` and \`pnpm typecheck\` check the rest |
| \`data/\` | what the app keeps, out of git${web ? ": copy it before you erase this folder" : ""} |
| \`${VENDOR}/\` | the kit's shared code: not to edit, \`create.mjs --update\` replaces it. Its reference is its \`README.md\` |

The files that came from the kit are under the MIT licence (\`${VENDOR}/LICENSE\`)${web ? "; the libraries of `ui/vendor/` keep theirs, beside them" : ""}. The app's
own licence is yours to choose: \`package.json\` says \`UNLICENSED\` until then.
`;

const IGNORED = ["node_modules/", "data/", "dist/", "coverage/", "reports/", ".wrangler/", ".dev.vars", ".env", ".env.*"];

/** Writes a new app; answers its folder. */
export function createApp({ id, folder, name = id, port = 8820, template = "web", colour }) {
  if (!ID.test(id ?? "")) throw new Refused("the id is lowercase letters, digits and single dashes, a letter first: my-garden");
  if (!["web", "service"].includes(template)) throw new Refused("--template is web or service");
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Refused("--port is a whole number from 1024 to 65535");
  // The name goes as it is into HTML, JSON, TypeScript and PowerShell.
  if (!name.trim() || name.length > 60 || /["'`<>&\\{}$\p{Cc}]/u.test(name)) throw new Refused("the name is 1 to 60 characters, without quotes, < > & \\ { } or $");
  if (colour !== undefined) {
    if (template !== "web") throw new Refused("--colour is for an app with a page");
    try { lookOf(colour); } catch (e) { throw e instanceof LookRefused ? new Refused(`--colour is a #rrggbb colour that is not a grey: ${colour}`) : e; }
  }
  const root = resolve(folder ?? id);
  if (existsSync(root) && (!statSync(root).isDirectory() || readdirSync(root).some((n) => n !== ".git"))) throw new Refused(`${root} is there already and is not empty: nothing written`);

  const layers = ["template", "template-web", ...(template === "service" ? ["template-service"] : [])];
  const sources = new Map(layers.flatMap((l) => under(join(KIT, l)).map((p) => [p, join(KIT, l, p)])));
  const declined = JSON.parse(readFileSync(sources.get("kit.json"), "utf8")).declined ?? [];
  const words = { "{id}": id, "{name}": name, "{kit_version}": kitVersion(), "{env_id}": id.toUpperCase().replaceAll("-", "_"), "{port}": String(port) };
  for (const [path, source] of sources) {
    if (declined.some((d) => path === d || (d.endsWith("/") && path.startsWith(d)))) continue;
    let bytes = readFileSync(source);
    if (!path.startsWith("ui/vendor/")) {
      let text = bytes.toString("utf8");
      for (const [word, value] of Object.entries(words)) text = text.replaceAll(word, () => value);
      bytes = Buffer.from(text);
    }
    put(root, path, bytes);
  }
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  put(root, "package.json", `${JSON.stringify({ ...pkg, license: "UNLICENSED", description: name }, null, 2)}\n`);
  put(root, ".gitignore", `${IGNORED.join("\n")}\n`);
  put(root, ".gitattributes", "* text=auto eol=lf\n");
  put(root, "README.md", README({ id, name, port, web: template === "web" }));
  writeShared(root, sharedCode());
  // Its colours before its icons, which take them: a new app never looks like the one before.
  if (template === "web") dress(root, colour === undefined ? { auto: true } : { colour });
  const icons = join(root, "tools", "make-icons.mjs");
  // By its real path, as Node names a script: reached through a link (macOS's temporary folders), it would do nothing.
  if (existsSync(icons)) execFileSync(process.execPath, [realpathSync(icons)], { stdio: "ignore" });
  return root;
}

/** Replaces the shared code of an app; answers the versions. Refused when someone edited the copy: the edit would be lost. */
export function updateApp(folder) {
  const root = resolve(folder);
  const vendor = join(root, VENDOR), stampFile = join(vendor, STAMP);
  if (!existsSync(stampFile)) throw new Refused(`${root} has no ${VENDOR}/${STAMP}: not an app of the kit`);
  const old = JSON.parse(readFileSync(stampFile, "utf8"));
  const here = under(vendor).filter((p) => p !== STAMP && p !== "LICENSE");
  const edited = [...new Set([...here, ...Object.keys(old.files)])].filter((p) => !existsSync(join(vendor, p)) || hashOf(readFileSync(join(vendor, p))) !== old.files[p]);
  if (edited.length) throw new Refused(`${VENDOR} was edited (${edited.join(", ")}): keep your change elsewhere, then delete the file or put it back`);
  const code = sharedCode();
  const kitJson = join(root, "kit.json");
  writeShared(root, code);
  writeFileSync(kitJson, `${JSON.stringify({ ...JSON.parse(readFileSync(kitJson, "utf8")), kit_version: kitVersion() }, null, 2)}\n`);
  return { root, from: old.version, to: code.version };
}

function main(argv) {
  let args;
  try {
    args = parseArgs({ args: argv, allowPositionals: true, options: { name: { type: "string" }, port: { type: "string" }, template: { type: "string" }, colour: { type: "string" }, update: { type: "string" }, help: { type: "boolean", short: "h" } } });
  } catch (e) {
    throw new Refused(`${e.message}\nusage: ${USAGE}`);
  }
  const { values: v, positionals: [id, folder, ...more] } = args;
  if (v.help) return console.log(`usage: ${USAGE}`);
  if (v.update !== undefined) {
    if (id !== undefined || v.name || v.port || v.template || v.colour) throw new Refused(`--update takes one folder and nothing else\nusage: ${USAGE}`);
    const { root, from, to } = updateApp(v.update);
    console.log(`${root}: the shared code went from ${from} to ${to}.\nNext, in that folder: pnpm install, pnpm test. Then read « What an update can ask of the app » in ${VENDOR}/README.md.`);
    return;
  }
  if (!id || more.length) throw new Refused(`usage: ${USAGE}`);
  const port = v.port === undefined ? 8820 : Number(v.port);
  const root = createApp({ id, folder, port, ...(v.name === undefined ? {} : { name: v.name }), ...(v.template === undefined ? {} : { template: v.template }), ...(v.colour === undefined ? {} : { colour: v.colour }) });
  console.log(`${root} is ready. Next:\n\n  cd ${JSON.stringify(root)}\n  pnpm install\n  pnpm start\n\nThen open http://127.0.0.1:${port}/${v.template === "service" ? "api/health" : ""}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    if (Number(process.versions.node.split(".")[0]) < 24) throw new Refused(`the kit needs Node.js 24 or later; this is ${process.versions.node} (https://nodejs.org)`);
    main(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    console.error(e.message);
    process.exitCode = 2;
  }
}
