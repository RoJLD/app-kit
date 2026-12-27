// Which version an update takes (src/alone/signed.ts), on real git repositories. No key is made here: what OpenSSH answers of a
// signature is played (a tag carries its signer's key in clear). tools/signed-trial.mjs, started by a person, does the same with
// real throwaway keys.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile, type Exec } from "../src/ai/node.ts";
import { chooseVersion, keepSigned, sayChoice, SEEN } from "../src/alone/signed.ts";

if (process.platform === "win32") vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let work: string, dev: string, copy: string;
// A person may sign every commit and tag of theirs: these are not theirs.
const PLAIN = ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];
const git = (cwd: string, ...a: string[]) => execFileSync("git", [...PLAIN, ...a], { cwd, encoding: "utf8" }).trim();

const exec: Exec = (command, args, o) => {
  if (!args.includes("verify-tag")) return execFile(command, args, o);
  const text = git(o.cwd!, "cat-file", "tag", args.at(-1)!);
  const key = /^key (\S+)$/m.exec(text)![1]!;
  const known = readFileSync(args[1]!.split("=")[1]!, "utf8").includes(key);
  return Promise.resolve({ code: known ? 0 : 1, out: "", err: known ? `Good "git" signature for owner with ED25519 key SHA256:${key}` : "No principal matched.", timedOut: false });
};

/** A version published, with the keys it lists. */
function publish(...keys: string[]): string {
  if (keys.length) writeFileSync(join(dev, "allowed_signers"), keys.map((k) => `owner namespaces="git" ssh-ed25519 ${k}\n`).join(""));
  git(dev, "add", "-A");
  git(dev, "commit", "-qm", "v", "--allow-empty");
  git(dev, "push", "-q", "origin", "main");
  return git(dev, "rev-parse", "HEAD");
}
let n = 0;
function sign(key: string, kind = "SSH SIGNATURE", commit = "HEAD"): string {
  const name = `signed/${++n}`;
  git(dev, "tag", "-a", "--cleanup=verbatim", "-m", `app\n-----BEGIN ${kind}-----\nkey ${key}\n-----END ${kind}-----`, name, commit);
  git(dev, "push", "-q", "origin", `refs/tags/${name}`);
  return name;
}
const head = () => git(copy, "rev-parse", "HEAD");
/** What an update does with the choice. */
async function update() {
  git(copy, "fetch", "-q", "origin", "main");
  const from = head();
  const c = await chooseVersion(copy, "origin", from, git(copy, "rev-parse", "origin/main"), exec);
  git(copy, "merge", "-q", "--ff-only", c.to);
  await keepSigned(copy, c, exec);
  return { ...c, said: sayChoice(c, from).join("\n") };
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "signed-"));
  dev = join(work, "dev");
  copy = join(work, "copy");
  git(work, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(work, "clone", "-q", "origin.git", "dev");
  git(dev, "checkout", "-qB", "main");
  publish();
  git(work, "clone", "-q", "origin.git", "copy");
});
afterEach(() => rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

describe("before the first signed version", () => {
  it("updates as it always did, a key listed or not, and says so", async () => {
    const first = publish();
    expect(await update()).toMatchObject({ signedOnly: false, to: first, signed: null, waiting: 0 });
    const listed = publish("K1");
    const r = await update();
    expect([r.to, head()]).toEqual([listed, listed]);
    expect(r.said).toContain("no signed version yet");
    expect((await execFile("git", ["rev-parse", "--verify", SEEN], { cwd: copy })).code).not.toBe(0);
  });
});

describe("from the first signed version on", () => {
  it("takes the signed version, and leaves what nobody signed", async () => {
    const good = publish("K1");
    const tag = sign("K1");
    publish();
    expect(await update()).toMatchObject({ signedOnly: true, to: good, signed: { tag, by: "owner" }, waiting: 1 });
    publish();
    const r = await update();
    expect([r.to, r.waiting, head()]).toEqual([good, 2, good]);
    expect(r.said).toContain("2 published commit(s) not taken");
  });

  it("holds for a copy that had gone past the signed version already", async () => {
    publish("K1");
    git(copy, "pull", "-q", "--ff-only");
    sign("K1");
    const past = publish();
    git(copy, "pull", "-q", "--ff-only");
    publish();
    expect(await update()).toMatchObject({ signedOnly: true, to: past, waiting: 1 });
    publish();
    expect((await update()).to).toBe(past);
  });

  it("refuses another key, even one the new version lists, and another kind of signature", async () => {
    const good = publish("K1");
    sign("K1");
    await update();
    publish("K1", "THIEF");
    sign("THIEF");
    sign("K1", "PGP SIGNATURE");
    const r = await update();
    expect(r.to).toBe(good);
    expect(r.refused).toHaveLength(2);
    expect(r.said).toMatch(/No principal matched[\s\S]*no SSH signature|no SSH signature[\s\S]*No principal matched/);
  });

  it("refuses a tag of the owner served under another name, a tag without a message, and one outside the published branch", async () => {
    const good = publish("K1");
    sign("K1");
    await update();
    publish();
    git(dev, "tag", "-a", "--cleanup=verbatim", "-m", "x\n-----BEGIN SSH SIGNATURE-----\nkey K1\n-----END SSH SIGNATURE-----", "kit-v9");
    git(dev, "push", "-q", "origin", "refs/tags/kit-v9:refs/tags/signed/stolen", "HEAD:refs/tags/signed/bare");
    git(dev, "checkout", "-qb", "side");
    git(dev, "commit", "-qm", "side", "--allow-empty");
    sign("K1");
    const r = await update();
    expect(r.to).toBe(good);
    expect(r.refused).toEqual(["signed/stolen: it was made under another name"]);
  });

  it("changes keys: the new one comes signed by the old, then the old one signs nothing more", async () => {
    publish("K1");
    sign("K1");
    await update();
    const both = publish("K1", "K2");
    sign("K1");
    const alone = publish("K2");
    sign("K2");
    // K2 is not known here yet: one version at a time.
    expect((await update()).to).toBe(both);
    expect((await update()).to).toBe(alone);
    publish();
    sign("K1");
    expect(await update()).toMatchObject({ to: alone, waiting: 1 });
  });

  it("keeps its rule when the published tags are gone, and stops when its list of keys is", async () => {
    publish("K1");
    const tag = sign("K1");
    await update();
    git(dev, "push", "-q", "origin", `:refs/tags/${tag}`);
    publish();
    expect(await update()).toMatchObject({ signedOnly: true, signed: null, waiting: 1 });
    git(dev, "rm", "-q", "allowed_signers");
    publish();
    sign("K1");
    await update();
    await expect(update()).rejects.toThrow("allowed_signers is gone");
  });
});
