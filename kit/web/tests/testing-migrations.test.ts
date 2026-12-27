// A migration that went out never changes (src/testing/migrations.ts), on a git repository of this test.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { releasedMigrations } from "../src/testing/migrations.ts";

// Each test starts git some fifteen times: on a loaded Windows PC that passes the default five seconds.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let root: string;
let repo: string;
const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "core.autocrlf=false", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const put = (name: string, text: string) => writeFileSync(join(repo, "migrations", name), text);
const commit = (message: string) => { git("add", "-A"); git("commit", "-q", "-m", message); };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kit-migrations-"));
  repo = join(root, "app");
  mkdirSync(join(repo, "migrations"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", repo], { stdio: "pipe" });
  put("0001_first.sql", "CREATE TABLE a (id TEXT);\n");
  put("0003_third.sql", "CREATE TABLE c (id TEXT);\n");
  commit("one");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the migrations a release shipped", () => {
  it("cannot be asked without a release or a default branch fetched", () => {
    expect(releasedMigrations(repo)).toBeNull();
    expect(releasedMigrations(join(root, "nowhere"))).toBeNull();
  });

  it("are fine when new ones come after them, whatever the line ends of the checkout", () => {
    git("tag", "v1.0.0");
    put("0001_first.sql", "CREATE TABLE a (id TEXT);\r\n");
    put("0004_fourth.sql", "CREATE TABLE d (id TEXT);\n");
    expect(releasedMigrations(repo)).toEqual({ since: "v1.0.0", shipped: ["0001_first.sql", "0003_third.sql"], problems: [] });
  });

  it("are named when one was changed or removed, or when a new one is ordered before them", () => {
    git("tag", "v1.0.0");
    put("0001_first.sql", "CREATE TABLE a (id TEXT, more TEXT);\n");
    rmSync(join(repo, "migrations", "0003_third.sql"));
    put("0002_second.sql", "CREATE TABLE b (id TEXT);\n");
    const found = releasedMigrations(repo)!.problems;
    expect(found.map((p) => p.replace(/;.*/, ""))).toEqual(["migrations/0001_first.sql: changed since v1.0.0", "migrations/0003_third.sql: removed since v1.0.0",
      "migrations/0002_second.sql: new, but ordered before 0003_third.sql, which went out with v1.0.0"]);
  });

  it("are those of the newest release this commit comes after", () => {
    git("tag", "v1.0.0");
    put("0004_fourth.sql", "CREATE TABLE d (id TEXT);\n");
    commit("two");
    git("tag", "v1.1.0");
    put("0004_fourth.sql", "CREATE TABLE d (id TEXT, more TEXT);\n");
    expect(releasedMigrations(repo)).toMatchObject({ since: "v1.1.0", problems: [expect.stringContaining("0004_fourth.sql: changed since v1.1.0")] });
  });

  it("have nothing to say of an app without migrations", () => {
    rmSync(join(repo, "migrations"), { recursive: true });
    commit("none");
    git("tag", "v2.0.0");
    expect(releasedMigrations(repo)).toEqual({ since: "v2.0.0", shipped: [], problems: [] });
  });
});

describe("the migrations of an app that tags no release", () => {
  let main: string;
  beforeEach(() => {
    execFileSync("git", ["init", "-q", "--bare", join(root, "origin.git")], { stdio: "pipe" });
    git("remote", "add", "origin", join(root, "origin.git"));
    git("push", "-q", "origin", "main");
    main = git("rev-parse", "--short=7", "HEAD");
  });

  it("are those of the default branch, where this work left it", () => {
    git("switch", "-q", "-c", "work");
    put("0003_third.sql", "CREATE TABLE c (id TEXT, more TEXT);\n");
    put("0004_fourth.sql", "CREATE TABLE d (id TEXT);\n");
    commit("work");
    expect(releasedMigrations(repo)).toEqual({ since: `origin/main at ${main}`, shipped: ["0001_first.sql", "0003_third.sql"],
      problems: [`migrations/0003_third.sql: changed since origin/main at ${main}; an installed store will never run the change, write a new migration`] });
  });

  it("cannot be asked on the default branch's own commit, unless a file is changed and not committed", () => {
    expect(releasedMigrations(repo)).toBeNull();
    put("0001_first.sql", "CREATE TABLE a (id TEXT, more TEXT);\n");
    expect(releasedMigrations(repo)?.problems).toHaveLength(1);
  });
});

describe("the migrations of an app that has a tag and went on", () => {
  let main: string;
  beforeEach(() => {
    execFileSync("git", ["init", "-q", "--bare", join(root, "origin.git")], { stdio: "pipe" });
    git("remote", "add", "origin", join(root, "origin.git"));
    git("tag", "v1.0.0");
    put("0005_fifth.sql", "CREATE TABLE e (id TEXT);\n");
    commit("after the tag");
    git("push", "-q", "origin", "main");
    main = git("rev-parse", "--short=7", "HEAD");
  });

  it("are the tag's and the default branch's: a migration merged after the tag has gone out too", () => {
    // An installed app takes the default branch, not the tag: it ran 0005. A later change of it must be named.
    git("switch", "-q", "-c", "work");
    put("0005_fifth.sql", "CREATE TABLE e (id TEXT, more TEXT);\n");
    put("0001_first.sql", "CREATE TABLE a (id TEXT, more TEXT);\n");
    commit("work");
    const got = releasedMigrations(repo)!;
    expect([got.since, got.shipped]).toEqual([`v1.0.0 and origin/main at ${main}`, ["0001_first.sql", "0003_third.sql", "0005_fifth.sql"]]);
    expect(got.problems.map((p) => p.replace(/;.*/, ""))).toEqual([`migrations/0001_first.sql: changed since origin/main at ${main}`, `migrations/0005_fifth.sql: changed since origin/main at ${main}`]);
  });

  it("are asked on the default branch itself too, against the tag", () => {
    expect(releasedMigrations(repo)).toEqual({ since: "v1.0.0", shipped: ["0001_first.sql", "0003_third.sql"], problems: [] });
  });

  it("are found through origin/HEAD when the default branch has another name", () => {
    git("branch", "-m", "main", "trunk");
    git("push", "-q", "origin", "trunk");
    git("update-ref", "-d", "refs/remotes/origin/main");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    git("switch", "-q", "-c", "work");
    put("0005_fifth.sql", "CREATE TABLE e (id TEXT, more TEXT);\n");
    commit("work");
    expect(releasedMigrations(repo)).toMatchObject({ since: `v1.0.0 and origin/trunk at ${main}`, problems: [expect.stringContaining("0005_fifth.sql: changed since origin/trunk")] });
  });
});

describe("where the app sits and how its files are named", () => {
  it("is read from the app's own folder when it is a folder of a larger repository", () => {
    const app = join(repo, "apps", "one");
    mkdirSync(join(app, "migrations"), { recursive: true });
    writeFileSync(join(app, "migrations", "0001_été.sql"), "CREATE TABLE s (id TEXT);\n");
    mkdirSync(join(app, "migrations", "old"));
    writeFileSync(join(app, "migrations", "old", "0000_gone.sql"), "CREATE TABLE g (id TEXT);\n");
    commit("an app in a folder");
    git("tag", "v1.0.0");
    expect(releasedMigrations(app)).toEqual({ since: "v1.0.0", shipped: ["0001_été.sql"], problems: [] });
    writeFileSync(join(app, "migrations", "0001_été.sql"), "CREATE TABLE s (id TEXT, more TEXT);\n");
    expect(releasedMigrations(app)!.problems).toEqual(["migrations/0001_été.sql: changed since v1.0.0; an installed store will never run the change, write a new migration"]);
  });

  it("takes for a release a tag that is a version, not any tag that starts with v", () => {
    git("tag", "validated");
    expect(releasedMigrations(repo)).toBeNull();
  });

  it("sees a migration added and not yet tracked on the default branch's own commit", () => {
    execFileSync("git", ["init", "-q", "--bare", join(root, "origin.git")], { stdio: "pipe" });
    git("remote", "add", "origin", join(root, "origin.git"));
    git("push", "-q", "origin", "main");
    put("0002_second.sql", "CREATE TABLE b (id TEXT);\n");
    expect(releasedMigrations(repo)!.problems.map((p) => p.replace(/,.*/, ""))).toEqual(["migrations/0002_second.sql: new"]);
  });
});

