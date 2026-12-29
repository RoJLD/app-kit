// What the kit gives an app's tests (src/testing.ts): the reads that write, found by calling them all.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";
import { filesUnder, HAS_FILE_MODES, PYTHON, reachGaps, type Reach, readsThatWrite, tryLink, unportable, watchWrites } from "../src/testing.ts";

describe("the reads that write", () => {
  it("names each one with its statements, and leaves the others and the writes out", async () => {
    const file = openSqlite(":memory:");
    file.exec("CREATE TABLE seen (id INTEGER PRIMARY KEY, n TEXT)");
    const watch = watchWrites(sqliteDb(file)), { db } = watch, app = new Hono(), asked: string[] = [];
    app.get("/api/list", async (c) => c.json(await db.all("SELECT * FROM seen")));
    app.get("/api/recent", async (c) => c.json(await db.first("WITH r AS (SELECT * FROM seen) SELECT * FROM r")));
    app.get("/api/open/:id", async (c) => {
      await db.run("INSERT INTO seen (n)\n  VALUES (?)", [c.req.param("id")]);
      await db.batch([{ sql: "DELETE FROM seen WHERE id < 0" }, { sql: "DELETE FROM seen WHERE id < 0" }]);
      return c.json(await db.first("WITH r AS (SELECT 1) UPDATE seen SET n = n RETURNING n"));
    });
    app.post("/api/list", async (c) => c.json(await db.run("DELETE FROM seen")));
    await db.run("DELETE FROM seen"); // before the calls: nobody's
    const out = await readsThatWrite(app, watch, (path) => { asked.push(path); return app.request(path.replace(":id", "7")); });
    expect(asked).toEqual(["/api/list", "/api/recent", "/api/open/:id"]);
    expect(out).toEqual({ "/api/open/:id": ["INSERT INTO seen (n) VALUES (?)", "DELETE FROM seen WHERE id < 0", "WITH r AS (SELECT 1) UPDATE seen SET n = n RETURNING n"] });
  });
});

describe("who reaches what", () => {
  // Two gardens. ada holds the first and its shop, bo works in its shop, cy holds the second.
  const PEOPLE = ["ada", "bo", "cy"], GARDENS: Record<string, string[]> = { "1": ["ada"], "2": ["cy"] };
  const garden = (guarded = true) => {
    const app = new Hono();
    app.use("/api/*", async (_, next) => next());
    app.use("/api/gardens/:id", async (_, next) => next());
    app.get("/api/gardens", (c) => c.json(Object.keys(GARDENS).filter((id) => !guarded || GARDENS[id]!.includes(c.req.header("who")!)).map((id) => `garden-${id}`)));
    app.get("/api/gardens/:id", (c) => (GARDENS[c.req.param("id")]?.includes(c.req.header("who")!) ? c.json({}) : c.json({}, 404)));
    // May bo do this at all? Yes. In that garden? The unguarded one does not ask.
    app.post("/api/gardens/:id/people", (c) => (!guarded || GARDENS[c.req.param("id")]!.includes(c.req.header("who")!) ? c.json({}) : c.json({}, 403)));
    return app;
  };
  const EXPECTED: Reach = { "GET /api/gardens": PEOPLE, "GET /api/gardens/:id": ["ada"], "POST /api/gardens/:id/people": ["ada"] };
  const gaps = (app: Hono, expected = EXPECTED, people = PEOPLE) =>
    reachGaps(app, people, expected, (who, method, path) => app.request(path.replace(":id", "1"), { method, headers: { who } }), (who) => (who === "ada" ? ["garden-2"] : who === "bo" ? ["garden-1", "garden-2"] : ["garden-1"]));

  it("says nothing when each person reaches what is theirs, a middleware being no route", async () => {
    expect(await gaps(garden())).toEqual([]);
  });

  it("names who gets in, and what a list shows to the wrong person", async () => {
    expect(await gaps(garden(false))).toEqual([
      "GET /api/gardens: ada reads « garden-2 »",
      "GET /api/gardens: bo reads « garden-1 »",
      "GET /api/gardens: bo reads « garden-2 »",
      "GET /api/gardens: cy reads « garden-1 »",
      "POST /api/gardens/:id/people: bo gets in",
      "POST /api/gardens/:id/people: cy gets in",
    ]);
  });

  it("names a route nobody spoke of, one mounted for all methods too, and what is no longer there", async () => {
    const app = garden();
    app.delete("/api/gardens/:id", (c) => c.json({}));
    app.all("/api/export", (c) => c.json({}));
    expect(await gaps(app, { ...EXPECTED, "GET /api/old": ["ada", "dan"] })).toEqual([
      "DELETE /api/gardens/:id: nobody said who may",
      "ALL /api/export: nobody said who may",
      "GET /api/old: no such route",
      "GET /api/old: nobody is called dan",
    ]);
  });

  it("names a person kept out who should not be, and an error given for a refusal", async () => {
    const app = new Hono();
    app.onError((_, c) => c.json({}, 500));
    app.post("/api/seeds", (c) => { if (c.req.header("who") === "cy") throw new Error("no garden"); return c.json({}, 400); });
    expect(await gaps(app, { "POST /api/seeds": ["ada"] })).toEqual(["POST /api/seeds: ada is kept out (400)", "POST /api/seeds: an error for cy, not a refusal (500)"]);
  });
});

describe("what differs between Windows and Linux", () => {
  it("lists a folder's files with / whatever the system, sorted; a link by its own name, not followed", () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-files-"));
    try {
      mkdirSync(join(dir, "b", "c"), { recursive: true });
      for (const f of ["z.ts", join("b", "a.ts"), join("b", "c", "d.ts")]) writeFileSync(join(dir, f), "");
      expect(filesUnder(dir)).toEqual(["b/a.ts", "b/c/d.ts", "z.ts"]);
      expect(filesUnder(dir + "/")).toEqual(["b/a.ts", "b/c/d.ts", "z.ts"]);
      // A junction is made on every Windows account: the link to a folder is listed once, and what it leads to is not.
      expect(tryLink(join(dir, "b"), join(dir, "to-b"), "junction")).toBe(true);
      expect(filesUnder(dir)).toEqual(["b/a.ts", "b/c/d.ts", "to-b", "z.ts"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("names this system's Python, and says whether a file has a mode as the system itself answers", () => {
    expect(["python", "python3"]).toContain(PYTHON);
    const dir = mkdtempSync(join(tmpdir(), "kit-mode-"));
    try {
      writeFileSync(join(dir, "a"), "");
      chmodSync(join(dir, "a"), 0o600);
      // Asked of the system, not of the same expression: where a file keeps the mode it was given, there are modes.
      expect((statSync(join(dir, "a")).mode & 0o077) === 0).toBe(HAS_FILE_MODES); // portable: this is the test of HAS_FILE_MODES itself
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("makes a link, or says that Windows refused: never another failure in silence", () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-link-"));
    try {
      writeFileSync(join(dir, "a"), "");
      const made = tryLink(join(dir, "a"), join(dir, "b"));
      if (process.platform !== "win32") expect(made).toBe(true);
      expect(filesUnder(dir)).toEqual(made ? ["a", "b"] : ["a"]);
      expect(() => tryLink(join(dir, "a"), join(dir, "nowhere", "b"))).toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("finds the forms that hold on one system only, with their line and what to use", () => {
    // Not written whole here: these are the forms the check looks for.
    const py = "python" + "3", link = "symlink" + "Sync", listing = "readdir" + "Sync";
    const found = unportable({
      "tests/a.test.ts": [
        `execFileSync("${py}", ["-V"]);`,
        `execSync("${py} tools/x.py");`,
        `${link}(a, b);`,
        `await symlink(a, b);`,
        `it("is for this user only", () => {`,
        `  expect(statSync(f).mode & 0o077).toBe(0);`,
        `});`,
        `${listing}(dir, { recursive: true }).filter((f) => !f.startsWith("texts/"));`,
        `const all = ${listing}(dir, {`,
        `  recursive: true,`,
        `}).map((f) => f);`,
      ].join("\n"),
    });
    expect(found.map((l) => l.replace(/: .*/, ""))).toEqual(["tests/a.test.ts:1", "tests/a.test.ts:2", "tests/a.test.ts:3", "tests/a.test.ts:4", "tests/a.test.ts:6", "tests/a.test.ts:8", "tests/a.test.ts:9"]);
    expect(found.join("\n")).toMatch(/PYTHON[\s\S]*tryLink[\s\S]*HAS_FILE_MODES[\s\S]*filesUnder/);
  });

  it("leaves alone what holds on both, and a line that says why it stays", () => {
    const py = "python" + "3", link = "symlink" + "Sync", listing = "readdir" + "Sync";
    expect(unportable({
      "tests/b.test.ts": [
        // a guard on the test's own line, then one inside the test
        `it.skipIf(!HAS_FILE_MODES)("is for this user only", () => expect(statSync(f).mode & 0o077).toBe(0));`,
        `it("is for this user only", () => {`,
        `  if (process.platform === "win32") return;`,
        `  expect(statSync(f).mode & 0o077).toBe(0);`,
        `});`,
        // not a file's mode
        `if (opts.mode && ready) go();`,
        // a junction needs no privilege
        `${link}(to, at, "junction");`,
        `${link}(`,
        `  to, at, "junction");`,
        // the paths are turned, on the same line or the next, in each usual way
        `${listing}(dir, { recursive: true }).map((f) => f.replaceAll("\\\\", "/"));`,
        `const held = ${listing}(dir, { recursive: true })`,
        `  .map((f) => f.replace(/\\\\/g, "/"));`,
        `${listing}(dir, { recursive: true }).map((f) => f.split(sep).join("/"));`,
        // entries, not names: the code builds the paths itself
        `${listing}(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());`,
        // not recursive: names without a separator
        `${listing}(dir).sort();`,
        `spawn("${py}"); // portable: a Linux container`,
      ].join("\n"),
    })).toEqual([]);
  });

  it("does not let a guard in one test cover the next", () => {
    const found = unportable({ "tests/c.test.ts": [
      `it("one", () => {`,
      `  if (process.platform === "win32") return;`,
      `  expect(statSync(f).mode & 0o077).toBe(0);`,
      `});`,
      `it("two", () => {`,
      `  expect(statSync(g).mode & 0o077).toBe(0);`,
      `});`,
    ].join("\n") });
    expect(found.map((l) => l.replace(/: .*/, ""))).toEqual(["tests/c.test.ts:6"]);
  });

  it("is held by the tests the kit itself lays in an app", () => {
    // The template's tests are the first ones every app's check reads: one of them written in a form the check
    // refuses would turn every app red.
    const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "template-web", "tests");
    const sources = Object.fromEntries(filesUnder(dir).filter((f) => f.endsWith(".ts")).map((f) => [`tests/${f}`, readFileSync(join(dir, f), "utf8")]));
    expect(Object.keys(sources)).toContain("tests/kit-copy.test.ts");
    expect(unportable(sources)).toEqual([]);
  });
});
