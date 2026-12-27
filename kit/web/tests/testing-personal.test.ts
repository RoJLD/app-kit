// Nothing personal in an app's files (src/testing/personal.ts). Every shape below is put together from parts, so
// that this file holds none of them whole.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { personal, trackedText, UNREAD } from "../src/testing/personal.ts";

const DASH = "-----";
const KEY = `${DASH}BEGIN PRIVATE KEY${DASH}`;
const TOKEN = "gh" + "p_" + "a1B2".repeat(9);
const AT = "@";
const MAIL = `someone${AT}gmail.com`;
const WIN = ["C:", "Users"].join("\\");
const HOME = "/" + "home" + "/";
const USERS = "/" + "Users" + "/";
const kinds = (text: string) => personal({ "f.txt": text }).map((l) => l.replace(/^f\.txt:\d+: /, ""));
// git for the test's own repositories: no signing, no global ignore list, and not the repository a hook may have named.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE)$/.test(k)));
const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, "-c", "core.excludesFile=", ...args], { stdio: "pipe", env });
const fresh = () => {
  const repo = mkdtempSync(join(tmpdir(), "kit-personal-"));
  execFileSync("git", ["init", "-q", repo], { stdio: "pipe", env });
  return repo;
};

describe("what is personal in a file", () => {
  it("is named by its file, its line and its kind, never by its value", () => {
    const found = personal({
      "src/a.ts": [`const key = "${KEY}\\nMIIEvQIBADANBgkqhkiG9w0BAQ";`, `fetch(url, { headers: { authorization: "${TOKEN}" } });`, "export const x = 1;"].join("\n"),
      "docs/b.md": [`Write to ${MAIL}.`, `Open ${WIN}\\someone\\app\\data.`, `See ${HOME}someone/app/ too.`].join("\n"),
      "keys/server.pem": `${KEY}\nMIIE\n`,
      ".env": "TOKEN=abc\n",
      ".env.example": "TOKEN=\n",
    });
    expect(found).toEqual(["src/a.ts:1: a private key", "src/a.ts:2: the shape of a GitHub token", "docs/b.md:1: a personal mail address",
      "docs/b.md:2: the path of a person's home folder", "docs/b.md:3: the path of a person's home folder",
      "keys/server.pem: a file of keys or of environment values, tracked by git", "keys/server.pem:1: a private key",
      ".env: a file of keys or of environment values, tracked by git"]);
    expect(found.join("\n")).not.toMatch(/MIIE|a1B2|someone/);
  });

  it("knows each shape of a key or a token", () => {
    const body = "a1B2c3D4".repeat(5);
    for (const [text, kind] of [
      ["sk-" + "ant-" + body, "the shape of an API key"],
      ["KEY_" + "sk-" + "ant-" + body, "the shape of an API key"], // after an underscore too
      ["sk-" + "proj-" + body, "the shape of an API key"],
      ["sk_" + "live_" + body, "the shape of an API key"],
      ["AI" + "za" + "x".repeat(35), "the shape of an API key"],
      ["github_" + "pat_" + body + body, "the shape of a GitHub token"],
      ["npm" + "_" + "a1B2c3".repeat(6), "the shape of an npm token"],
      ["AK" + "IA" + "ABCDEFGH12345678", "the shape of an AWS key"],
      ["AS" + "IA" + "ABCDEFGH12345678", "the shape of an AWS key"],
      ["xox" + "b-" + "1234-5678-" + body, "the shape of a Slack token"],
      ["xapp" + "-" + "1-A1-" + body, "the shape of a Slack token"],
    ] as const) expect([text.slice(0, 6), kinds(`token = "${text}"`)]).toEqual([text.slice(0, 6), [kind]]);
  });

  it("knows a private key however it is written, and not the code that writes one", () => {
    const pgp = `${DASH}BEGIN PGP PRIVATE KEY BLOCK${DASH}`;
    for (const text of [KEY, `"${KEY}\\nMIIE"`, `"${KEY}\\r\\nMIIE"`, `"${KEY}\\n" +`, `${KEY} MIIEvQIB`, pgp, `${DASH}BEGIN RSA PRIVATE KEY${DASH}`])
      expect([text, kinds(text)]).toEqual([text, ["a private key"]]);
    for (const text of ["return `" + KEY + "\\n${body}\\n`;", `const header = "${KEY}";`, "`" + KEY + "${nl}`"]) expect([text, kinds(text)]).toEqual([text, []]);
  });

  it("knows a home folder as each system writes it", () => {
    for (const text of [`${WIN}\\zed\\app`, `C:/` + `Users/zed/app`, `"C:\\\\` + `Users\\\\zed\\\\app"`, `cd /c` + `${USERS}zed/proj/`, `cd /mnt/c` + `${USERS}zed/proj/`,
      `DIR=${HOME}zed`, `"cwd": "${USERS}zed"`, `- ${HOME}zed:/data`, `${WIN}\\user.zed\\app`, `${WIN}\\Éric\\app`, `${HOME}zed/`])
      expect([text, kinds(text)]).toEqual([text, ["the path of a person's home folder"]]);
  });

  it("leaves alone what only looks like one: a placeholder, a system's own account, a page's route, an alias", () => {
    for (const text of [`It lives in ${WIN}\\name\\app, ${HOME}user/app/ or ~/app.`, `A path like ${HOME} alone.`, `${HOME}runner/work/`, `${HOME}pwuser/app/`, `${HOME}site/wwwroot/`,
      `${WIN}\\Administrator\\x`, `fetch("/users/profile/avatar")`, `https://api.example.com/users/octocat/repos`, `import Hero from "@${HOME}components/Hero";`, `./home/x/`, `src/pages${HOME}x`, // public-check:allow
      "Write to someone@example.com or bot@users.noreply.github.com.", `a@b`, `${AT}gmail.com alone`])
      expect([text, kinds(text)]).toEqual([text, []]);
  });

  it("leaves alone a line that says why it stays, and a file a person allowed by its path", () => {
    for (const mark of ["personal:allow", "gitleaks:allow", "public-check:allow"]) expect(kinds(`const rfc = "${TOKEN}"; // a published test value, ${mark}`)).toEqual([]);
    const sources = { "certs/ca.pem": `${DASH}BEGIN CERTIFICATE${DASH}\n`, "fixtures/big.json": UNREAD, "fixtures/mail.json": `{"to":"${MAIL}"}` };
    expect(personal(sources).map((l) => l.replace(/: .*/, ""))).toEqual(["certs/ca.pem", "fixtures/big.json", "fixtures/mail.json:1"]);
    expect(personal(sources, { allow: ["certs/ca.pem", "fixtures/big.json", "fixtures/mail.json"] })).toEqual([]);
  });

  it("names a file of keys by its name, whatever its case, and not a template of one", () => {
    const named = (path: string) => personal({ [path]: "" }).length;
    for (const path of [".env", ".env.local", "config/.ENV", "id_rsa", "keys/id_ed25519", "S.PEM", "certs/site.key", "a.p12"]) expect([path, named(path)]).toEqual([path, 1]);
    for (const path of [".env.example", ".env.sample", ".env.template", "id_rsa.pub", "environment.ts", "pem.ts"]) expect([path, named(path)]).toEqual([path, 0]);
  });

  it("reads a long line once: a megabyte without a space takes no time to speak of", () => {
    const started = Date.now();
    expect(kinds("a".repeat(1_000_000))).toEqual([]);
    expect(kinds("a".repeat(500_000) + AT + "gmail.com")).toEqual(["a personal mail address"]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("the files of an app", () => {
  it("are those git tracks, as text: not the kit's copy nor a lock file; a picture keeps its name alone", () => {
    const repo = fresh();
    try {
      for (const d of ["src", "vendor/hub-web-kit", "web"]) mkdirSync(join(repo, d), { recursive: true });
      writeFileSync(join(repo, "src/a.ts"), "export const a = 1;\n");
      writeFileSync(join(repo, "vendor/hub-web-kit/b.ts"), "export const b = 1;\n");
      writeFileSync(join(repo, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
      writeFileSync(join(repo, "web/icon.png"), Buffer.from([137, 80, 78, 71, 0, 1]));
      writeFileSync(join(repo, "web/blob.bin"), Buffer.from([1, 0, 2]));
      writeFileSync(join(repo, "untracked.ts"), "export const u = 1;\n");
      git(repo, "add", "-f", "src", "vendor", "web", "pnpm-lock.yaml");
      expect(trackedText(repo)).toEqual({ "src/a.ts": "export const a = 1;\n", "web/blob.bin": "", "web/icon.png": "" });
      // A file tracked and deleted, not committed yet: nothing to read, and no failure.
      rmSync(join(repo, "src/a.ts"));
      expect(trackedText(repo)).toEqual({ "src/a.ts": "", "web/blob.bin": "", "web/icon.png": "" });
      // From a folder of the repository: that folder's files, named from it.
      expect(trackedText(join(repo, "web"))).toEqual({ "blob.bin": "", "icon.png": "" });
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  it("are read whatever Windows wrote them in, and a text file that cannot be read is said, not passed over", () => {
    const repo = fresh();
    try {
      const line = `token = "${TOKEN}"\n`;
      writeFileSync(join(repo, "le.ps1"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(line, "utf16le")]));
      writeFileSync(join(repo, "be.txt"), Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(line, "utf16le").swap16()]));
      writeFileSync(join(repo, "odd.json"), Buffer.from([123, 0, 125]));
      git(repo, "add", "-f", "-A");
      const files = trackedText(repo)!;
      expect([files["le.ps1"], files["be.txt"], files["odd.json"]]).toEqual([line, line, UNREAD]);
      expect(personal(files).sort()).toEqual(["be.txt:1: the shape of a GitHub token", "le.ps1:1: the shape of a GitHub token",
        "odd.json: a text file that was not read (over 20 MB, not text inside, or not readable): nothing can be said of it"]);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  it("do not include a link nor another repository held inside, which are not read", () => {
    // What git answers, handed in: a link (120000) to a folder and a submodule (160000) would each fail a read.
    const listed = ["100644 a 0\tsrc/a.ts", "120000 b 0\tdocs", "160000 c 0\tlib/other", "100644 d 0\tvendor/x.ts"].join("\0") + "\0";
    const repo = fresh();
    try {
      mkdirSync(join(repo, "src")); mkdirSync(join(repo, "docs")); mkdirSync(join(repo, "lib", "other"), { recursive: true });
      writeFileSync(join(repo, "src/a.ts"), "x\n");
      expect(trackedText(repo, (args) => (args.includes("ls-files") ? listed : ""))).toEqual({ "src/a.ts": "x\n", docs: "" });
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  it("cannot be asked outside a git repository, the one case that is skipped", () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-personal-"));
    try {
      // GIT_CEILING_DIRECTORIES: this folder may itself sit under a repository on the machine that runs the test.
      const was = process.env.GIT_CEILING_DIRECTORIES;
      process.env.GIT_CEILING_DIRECTORIES = join(dir, "..");
      try {
        expect(trackedText(dir)).toBeNull();
        expect(trackedText(join(dir, "nowhere"))).toBeNull();
      } finally { if (was === undefined) delete process.env.GIT_CEILING_DIRECTORIES; else process.env.GIT_CEILING_DIRECTORIES = was; }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("fails, and does not skip, when git refuses for any other reason", () => {
    const refusing = (stderr: string, code?: string) => () => { throw Object.assign(new Error("git"), { stderr, code }); };
    expect(() => trackedText(".", refusing("fatal: detected dubious ownership in repository at 'x'"))).toThrow();
    expect(() => trackedText(".", refusing("fatal: bad config line 1 in file .git/config"))).toThrow();
    expect(trackedText(".", refusing("fatal: not a git repository (or any of the parent directories): .git"))).toBeNull();
    expect(trackedText(".", refusing("", "ENOENT"))).toBeNull();
    // The listing itself failing is not « no file » either.
    expect(() => trackedText(".", (args) => { if (args.includes("ls-files")) throw new Error("index file corrupt"); return ""; })).toThrow("index file corrupt");
  });
});
