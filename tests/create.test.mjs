// create.mjs, the vendored libraries' hashes, and the guide: a test follows docs/getting-started.md to the letter, on an app
// it makes, installs and starts. Node's own test runner: nothing to install for the kit itself, but pnpm and the network.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createApp, Refused, updateApp } from "../create.mjs";
import { followGuide, makeGarden } from "../example.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "app-kit-"));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 5 }));

const textOf = (root, path) => readFileSync(join(root, path), "utf8");
const under = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));

test("the vendored libraries are the ones their makers published", () => {
  const { libraries } = JSON.parse(textOf(REPO, "kit/vendor.json"));
  for (const file of libraries.flatMap((l) => l.files)) {
    const hash = createHash("sha256").update(readFileSync(join(REPO, "kit/template/ui/vendor", file.path))).digest("hex");
    assert.equal(hash, file.sha256, file.path);
  }
});

test("a new app has its name everywhere, its licence to choose, and the kit's licence beside the kit's code", () => {
  const root = createApp({ id: "tiny-app", folder: join(work, "tiny"), name: "Été à la mer", port: 8841 });
  for (const file of under(root)) {
    if (file.includes(join("ui", "vendor")) || file.includes(join("vendor", "hub-web-kit"))) continue; // copied as they are
    assert.doesNotMatch(readFileSync(file, "utf8"), /\{(?:id|name|kit_version|env_id|port)\}/, file);
  }
  assert.match(textOf(root, "web/index.html"), /<h1>Été à la mer<\/h1>/);
  assert.match(textOf(root, "src/node/server.ts"), /TINY_APP_PORT", fallback: 8841/);
  assert.equal(JSON.parse(textOf(root, "package.json")).license, "UNLICENSED");
  assert.equal(textOf(root, "vendor/hub-web-kit/LICENSE"), textOf(REPO, "LICENSE"));
  assert.match(textOf(root, ".gitignore"), /^data\/$/m);
  assert.ok(existsSync(join(root, "web/icons/icon-512.png")));
});

test("a new app has colours of its own, from its id or from the one given", () => {
  const drawn = createApp({ id: "tiny-look", folder: join(work, "look") });
  assert.doesNotMatch(textOf(drawn, "web/look.css"), /#1b64be/);
  assert.match(textOf(drawn, "web/look.css"), /drawn from the app's id/);
  const given = createApp({ id: "tiny-rust", folder: join(work, "rust"), colour: "#b4532a" });
  assert.match(textOf(given, "web/look.css"), /--ui-accent: light-dark\(#b4532a, /);
  const bar = JSON.parse(textOf(given, "web/manifest.webmanifest")).theme_color;
  assert.match(textOf(given, "web/icons/icon.svg"), new RegExp(`fill="${bar}"`)); // the icons are drawn after, in the same colour
  for (const bad of [{ colour: "red" }, { colour: "#777777" }, { colour: "#b4532a", template: "service" }]) {
    assert.throws(() => createApp({ id: "ok", folder: join(work, "never-look"), ...bad }), Refused, JSON.stringify(bad));
  }
  assert.equal(existsSync(join(work, "never-look")), false);
});

test("the garden is a new app with its own page, its colours and its files kept offline", () => {
  const root = makeGarden(join(work, "garden"));
  assert.match(textOf(root, "web/index.html"), /class="ui-stage"/);
  assert.deepEqual(JSON.parse(textOf(root, "web/look.json")).palettes.map((p) => p.id), ["printemps", "automne"]);
  for (const file of ["stage.css", "stage.js"]) { assert.ok(existsSync(join(root, "ui", file))); assert.ok(textOf(root, "web/sw.js").includes(`"/ui/${file}"`)); }
});

test("an app is made whole through a folder that is a link", () => {
  mkdirSync(join(work, "real"));
  symlinkSync(join(work, "real"), join(work, "link"), "junction");
  symlinkSync(REPO, join(work, "kit-link"), "junction");
  execFileSync(process.execPath, [join(work, "kit-link", "create.mjs"), "linked", join(work, "link", "app")]);
  assert.ok(existsSync(join(work, "real", "app", "web/icons/icon-512.png")));
  rmSync(join(work, "kit-link"));
});

test("a service has no page", () => {
  const root = createApp({ id: "tiny-service", folder: join(work, "service"), template: "service" });
  assert.deepEqual(["web", "ui", "devkit", "migrations"].filter((d) => existsSync(join(root, d))), []);
  // The tests that read a page or its look: they would fail wherever there is a browser.
  assert.deepEqual(["pages", "states"].filter((t) => existsSync(join(root, "tests", `${t}.test.ts`))), []);
  assert.ok(existsSync(join(root, "src/node/server.ts")));
});

test("a folder in use, a wrong id, a name that would break the page: refused, nothing written", () => {
  const used = join(work, "used");
  mkdirSync(used);
  writeFileSync(join(used, "mine.txt"), "mine");
  assert.throws(() => createApp({ id: "used", folder: used }), Refused);
  assert.deepEqual(readdirSync(used), ["mine.txt"]);
  for (const bad of [{ id: "My App" }, { id: "../up" }, { id: "a--b" }, { id: "ok", name: "<b>" }, { id: "ok", name: 'a"b' }, { id: "ok", port: 80 }, { id: "ok", template: "other" }]) {
    assert.throws(() => createApp({ folder: join(work, "never"), ...bad }), Refused, JSON.stringify(bad));
  }
  assert.equal(existsSync(join(work, "never")), false);
});

test("an update replaces the shared code alone, and refuses an edited one", () => {
  const root = createApp({ id: "old", folder: join(work, "old") });
  writeFileSync(join(root, "web/app.js"), "// mine");
  updateApp(root);
  assert.equal(textOf(root, "web/app.js"), "// mine");
  const file = join(root, "vendor/hub-web-kit/src/store/db.ts");
  writeFileSync(file, `${readFileSync(file, "utf8")}\n// an edit`);
  assert.throws(() => updateApp(root), /src\/store\/db\.ts/);
  assert.match(readFileSync(file, "utf8"), /an edit/);
  assert.throws(() => updateApp(work), Refused);
});

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function health(url) {
  for (let i = 0; i < 100; i++) {
    const res = await fetch(`${url}/api/health`).catch(() => null);
    if (res?.ok) return;
    await wait(200);
  }
  throw new Error(`${url} does not answer`);
}

test("the guide, step by step: made, installed, changed, tested, started twice", { timeout: 900_000 }, async () => {
  const root = createApp({ id: "books", folder: join(work, "books"), name: "Books", port: 8842 });
  const shell = process.platform === "win32"; // pnpm is a .cmd there
  const pnpm = (...args) => execFileSync("pnpm", args, { cwd: root, shell, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  pnpm("install");
  pnpm("test");
  assert.equal(followGuide(root), 8);
  for (const script of ["test", "lint", "typecheck", "build"]) pnpm(script);

  const url = "http://127.0.0.1:8842";
  const run = async (visit) => {
    const server = spawn(process.execPath, ["dist/server.js"], { cwd: root, stdio: "ignore" });
    const ended = new Promise((done) => server.once("exit", done));
    try {
      await health(url);
      return await visit();
    } finally {
      server.kill();
      await ended;
    }
  };
  await run(async () => {
    assert.match(await (await fetch(url)).text(), /id="add-book"/);
    assert.equal((await fetch(`${url}/books.js`)).status, 200);
    const body = JSON.stringify({ title: "Emma" });
    assert.equal((await fetch(`${url}/api/books`, { method: "POST", headers: { "content-type": "application/json" }, body })).status, 201);
    const foreign = { "content-type": "application/json", origin: "https://evil.example" };
    assert.equal((await fetch(`${url}/api/books`, { method: "POST", headers: foreign, body })).status, 403);
  });
  await run(async () => assert.deepEqual((await (await fetch(`${url}/api/books`)).json()).map((b) => b.title), ["Emma"]));

  // An app may decline its colours' file: the kit's own are read. It may decline the kit's libraries: what reads its colours with one of them is skipped, not failed.
  rmSync(join(root, "web/look.css"));
  const states = () => pnpm("exec", "vitest", "run", "tests/states.test.ts").replace(/\x1b\[[0-9;]*m/g, ""); // a CI has it in colours
  assert.match(states(), /Tests +1 (passed|skipped)/);
  rmSync(join(root, "ui/vendor"), { recursive: true });
  assert.match(states(), /Tests +1 skipped/);
});
