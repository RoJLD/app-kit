import { createECDH, createPublicKey, randomBytes, sign, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPush, PUSH_MIGRATION } from "../src/push/index.ts";
import { encrypt, loadPushKeys, MAX_PAYLOAD, newVapidKeys, nodeSender, readPushConfig, scalar32, secretEnvVar, secretPath, vapidAuthorization, vapidFrom, vapidKeysOf, writeVapidKeys } from "../src/push/node.ts";
import { DatabaseSync } from "node:sqlite";
import { sqliteDb } from "../src/store/sqlite-node.ts";
import { decrypt, fakePush, RFC, unb64 } from "../src/testing/push.ts";

const FCM = "https://fcm.googleapis.com/fcm/send/abc";

describe("Web Push encryption (RFC 8291)", () => {
  it("gives the RFC's example byte for byte", () => {
    const body = encrypt(unb64(RFC.plaintext), { p256dh: RFC.uaPublic, auth: RFC.auth }, { salt: unb64(RFC.salt), serverPrivate: unb64(RFC.asPrivate) });
    expect(Buffer.from(body).equals(Buffer.concat([unb64(RFC.header), unb64(RFC.ciphertext)]))).toBe(true);
  });

  it("is read back by the device, with a fresh salt and server key each time", () => {
    const text = Buffer.from(JSON.stringify({ title: "Garden", body: "Water the tomatoes" }));
    const a = encrypt(text, { p256dh: RFC.uaPublic, auth: RFC.auth }), b = encrypt(text, { p256dh: RFC.uaPublic, auth: RFC.auth });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect(decrypt(a).toString()).toBe(text.toString());
  });

  it("refuses a message larger than one record", () => {
    expect(() => encrypt(new Uint8Array(MAX_PAYLOAD + 1), { p256dh: RFC.uaPublic, auth: RFC.auth })).toThrow(RangeError);
    expect(MAX_PAYLOAD).toBe(3993);
  });
});

describe("VAPID (RFC 8292)", () => {
  const keys = newVapidKeys();
  const vapid = vapidFrom(keys.publicKey, keys.privateKey, "mailto:owner@example.invalid");

  it("signs a JWT for the push service's origin, which the public key verifies", () => {
    const now = new Date("2026-12-08T08:00:00Z");
    const h = vapidAuthorization(FCM, vapid, now);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
    expect(m[4]).toBe(keys.publicKey);
    expect(JSON.parse(unb64(m[1]!).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(unb64(m[2]!).toString())).toEqual({ aud: "https://fcm.googleapis.com", exp: now.getTime() / 1000 + 43200, sub: "mailto:owner@example.invalid" });
    const pub = unb64(keys.publicKey);
    const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
    expect(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, unb64(m[3]!))).toBe(true);
  });

  it("keeps a private key whose first byte is zero on its 32 bytes, and reads one a kit before 0.13.0 wrote on 31", () => {
    // node:crypto's getPrivateKey drops the leading zero bytes: one fresh key in 256 came out 31 bytes long, which
    // vapidFrom then refused ("the VAPID keys must be a P-256 pair"), so push-node.test.ts failed about one run in five.
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(Buffer.concat([Buffer.from([0]), randomBytes(31)]));
    expect(ecdh.getPrivateKey().length).toBeLessThan(32);
    const zero = vapidKeysOf(ecdh);
    expect(unb64(zero.privateKey)).toHaveLength(32);
    expect(zero.privateKey).toMatch(/^A[A-Za-z0-9_-]{42}$/);
    expect(vapidFrom(zero.publicKey, zero.privateKey, "https://garden.example").publicKey).toBe(zero.publicKey);
    const old = vapidFrom(zero.publicKey, ecdh.getPrivateKey().toString("base64url"), "https://garden.example");
    expect(verify("sha256", Buffer.from("x"), { key: createPublicKey(old.key), dsaEncoding: "ieee-p1363" }, sign("sha256", Buffer.from("x"), { key: old.key, dsaEncoding: "ieee-p1363" }))).toBe(true);
    expect(scalar32(new Uint8Array([1]))).toEqual(Buffer.concat([Buffer.alloc(31), Buffer.from([1])]));
    expect(() => scalar32(new Uint8Array(33))).toThrow("32 bytes at most");
    for (let i = 0; i < 512; i++) expect(unb64(newVapidKeys().privateKey)).toHaveLength(32);
  });

  it("refuses keys that are not a pair, and a subject that is no contact", () => {
    const other = newVapidKeys();
    expect(() => vapidFrom(keys.publicKey, other.privateKey, "https://garden.example")).toThrow("not the private key's");
    expect(() => vapidFrom(keys.publicKey.slice(0, 20), keys.privateKey, "https://garden.example")).toThrow("P-256 pair");
    expect(() => vapidFrom(keys.publicKey, keys.privateKey, "garden")).toThrow("mailto: or https:");
  });
});

describe("the sender", () => {
  const keys = newVapidKeys();
  const vapid = vapidFrom(keys.publicKey, keys.privateKey, "https://garden.example");

  it("posts the encrypted message with its VAPID header to a known push service", async () => {
    const svc = fakePush();
    const send = nodeSender(vapid, { fetch: svc.fetch, now: () => new Date("2026-12-08T08:00:00Z"), ttl: 3600 });
    expect(await send({ endpoint: FCM, p256dh: RFC.uaPublic, auth: RFC.auth }, JSON.stringify({ title: "Garden" }))).toBe(201);
    expect(svc.calls[0]).toMatchObject({ url: FCM, message: { title: "Garden" }, headers: { "content-encoding": "aes128gcm", ttl: "3600", urgency: "normal" } });
    expect(svc.calls[0]!.headers.authorization).toMatch(new RegExp(`^vapid t=.+, k=${keys.publicKey}$`));
  });

  it("refuses an endpoint off the push services", async () => {
    const send = nodeSender(vapid, { fetch: fakePush().fetch });
    await expect(send({ endpoint: "https://evil.example/x", p256dh: RFC.uaPublic, auth: RFC.auth }, "{}")).rejects.toThrow("not a push service's endpoint");
  });

  it("delivers through notify to a fake push service over HTTP, which decrypts it", async () => {
    const got: { auth: string; message: unknown }[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        got.push({ auth: String(req.headers.authorization), message: JSON.parse(decrypt(Buffer.concat(chunks)).toString()) });
        res.writeHead(req.url === "/gone" ? 410 : 201).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const raw = new DatabaseSync(":memory:");
      raw.exec(PUSH_MIGRATION);
      const push = createPush({ db: sqliteDb(raw), publicKey: keys.publicKey, send: nodeSender(vapid, { accept: (e) => e.startsWith(base) }) });
      await push.store.save("local", { endpoint: `${base}/live`, p256dh: RFC.uaPublic, auth: RFC.auth }, null, "2026-12-08T09:00:00Z");
      await push.store.save("local", { endpoint: `${base}/gone`, p256dh: RFC.uaPublic, auth: RFC.auth }, null, "2026-12-08T09:00:01Z");
      expect(await push.notify("local", { title: "Garden", url: "/" })).toEqual({ sent: 1, gone: 1, failed: [] });
      expect(got.map((g) => g.message)).toEqual([{ title: "Garden", url: "/" }, { title: "Garden", url: "/" }]);
      expect(got[0]!.auth).toMatch(/^vapid t=/);
      expect((await push.store.list(null)).map((r) => r.endpoint)).toEqual([`${base}/live`]);
    } finally {
      server.close();
    }
  });
});

describe("the app's keys", () => {
  let dir = "";
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));
  const fresh = () => (dir = mkdtempSync(join(tmpdir(), "push-keys-")));

  it("live in the brain's secrets store, or where BRAIN_SECRET_<NAME> says", () => {
    expect(secretEnvVar("hub-demo-vapid")).toBe("BRAIN_SECRET_HUB_DEMO_VAPID");
    expect(secretPath("hub-demo-vapid", {}, "/home/r")).toBe(join("/home/r", ".brain", "secrets", "hub-demo-vapid")); // public-check:allow
    expect(secretPath("hub-demo-vapid", { BRAIN_HOME: "/b" }, "/home/r")).toBe(join("/b", "secrets", "hub-demo-vapid")); // public-check:allow
    expect(secretPath("hub-demo-vapid", { BRAIN_HOME: "/b", BRAIN_SECRET_HUB_DEMO_VAPID: "/elsewhere/k" })).toBe("/elsewhere/k");
    expect(() => secretPath("../x")).toThrow("not a secret's name");
  });

  it("are made once: the public key in push.json, the private one in its secret, never answered", () => {
    const root = fresh();
    writeFileSync(join(root, "push.json"), JSON.stringify({ publicKey: null, subject: null, secret: "hub-demo-vapid", note: "kept" }));
    const env = { BRAIN_HOME: join(root, "brain") };
    expect(loadPushKeys(root, env)).toMatchObject({ state: "off", publicKey: null });
    const made = writeVapidKeys(root, { env });
    expect(Object.keys(made).sort()).toEqual(["publicKey", "secretFile"]);
    expect(made.secretFile).toBe(join(root, "brain", "secrets", "hub-demo-vapid"));
    const cfg = JSON.parse(readFileSync(join(root, "push.json"), "utf8"));
    expect(cfg).toEqual({ publicKey: made.publicKey, subject: null, secret: "hub-demo-vapid", note: "kept" });
    const priv = readFileSync(made.secretFile, "ascii");
    expect(priv).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(cfg)).not.toContain(priv);
    if (process.platform !== "win32") expect(statSync(made.secretFile).mode & 0o077).toBe(0);
    expect(() => writeVapidKeys(root, { env })).toThrow("a key exists already");
    expect(loadPushKeys(root, env)).toMatchObject({ state: "no-subject", publicKey: made.publicKey });
    writeFileSync(join(root, "push.json"), JSON.stringify({ ...cfg, subject: "mailto:owner@example.invalid" }));
    const ready = loadPushKeys(root, env);
    expect(ready).toMatchObject({ state: "ready", publicKey: made.publicKey, vapid: { subject: "mailto:owner@example.invalid" } });
    const again = writeVapidKeys(root, { env, replace: true });
    expect(again.publicKey).not.toBe(made.publicKey);
    expect(readPushConfig(root).subject).toBe("mailto:owner@example.invalid");
  });

  it("are each app's own when push.json is not there, or gives no name", () => {
    const home = fresh();
    const env = { BRAIN_HOME: join(home, "brain") };
    const shared = join(home, "brain", "secrets", "hub-app-vapid");
    mkdirSync(join(home, "brain", "secrets"), { recursive: true });
    writeFileSync(shared, "another app's");
    const made = ["garden", "kitchen"].map((app) => {
      const root = fresh();
      writeFileSync(join(root, "kit.json"), JSON.stringify({ app }));
      if (app === "kitchen") writeFileSync(join(root, "push.json"), JSON.stringify({ publicKey: null, subject: null }));
      expect(loadPushKeys(root, env)).toMatchObject({ state: "off" });
      const { secretFile } = writeVapidKeys(root, { env });
      expect(secretFile).toBe(join(home, "brain", "secrets", `hub-${app}-vapid`));
      expect(JSON.parse(readFileSync(join(root, "push.json"), "utf8")).secret).toBe(`hub-${app}-vapid`);
      expect(loadPushKeys(root, env)).toMatchObject({ state: "no-subject" });
      return secretFile;
    });
    expect(new Set(made).size).toBe(2);
    expect(readFileSync(shared, "utf8")).toBe("another app's");
  });

  it("stay where they are when a phone already subscribes with them", () => {
    // Written before web-kit 0.29.2: the shared name, said in push.json, or a push.json by hand that does not say it.
    for (const secret of ["hub-app-vapid", undefined]) {
      const root = fresh();
      const env = { BRAIN_HOME: join(root, "brain") };
      const pair = newVapidKeys();
      writeFileSync(join(root, "kit.json"), JSON.stringify({ app: "garden" }));
      writeFileSync(join(root, "push.json"), JSON.stringify({ publicKey: pair.publicKey, subject: "https://garden.example", secret }));
      mkdirSync(join(root, "brain", "secrets"), { recursive: true });
      writeFileSync(join(root, "brain", "secrets", "hub-app-vapid"), pair.privateKey);
      expect(loadPushKeys(root, env)).toMatchObject({ state: "ready", publicKey: pair.publicKey });
      expect(() => writeVapidKeys(root, { env })).toThrow("a key exists already");
    }
  });

  it("say what is broken without naming a key", () => {
    const root = fresh();
    const env = { BRAIN_SECRET_HUB_APP_VAPID: join(root, "k") };
    expect(readPushConfig(root)).toEqual({ publicKey: null, subject: null, secret: "hub-app-vapid" });
    writeFileSync(join(root, "k"), newVapidKeys().privateKey);
    expect(loadPushKeys(root, env)).toMatchObject({ state: "broken", why: expect.stringContaining("no publicKey") });
    const pair = newVapidKeys();
    writeFileSync(join(root, "push.json"), JSON.stringify({ publicKey: pair.publicKey, subject: "https://garden.example" }));
    const wrong = loadPushKeys(root, env);
    expect(wrong).toMatchObject({ state: "broken", why: expect.stringContaining("not the private key's") });
    expect(JSON.stringify(wrong)).not.toContain(readFileSync(join(root, "k"), "ascii"));
    rmSync(join(root, "k"));
    expect(loadPushKeys(root, env)).toMatchObject({ state: "broken", why: expect.stringContaining("the private key is missing") });
  });
});
