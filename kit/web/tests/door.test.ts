// The app's https door (../src/server/door.ts), on real sockets: Tailscale is played by a client that writes the first
// line it writes, then speaks https.
import { chmodSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { certificateFolder, doorPort, keyOpenToOthers, readCertificate } from "../src/alone/certificate.ts";
import { openDoor } from "../src/server/door.ts";
import { buildServer, startServer } from "../src/server/node.ts";
import { Hono } from "hono";
import { makeCertificate, putCertificate } from "./certificate.ts";

const NAME = "pc.home.example";
const LINE = "PROXY TCP4 100.64.0.7 100.64.0.1 51000 8830\r\n";
let folder: string, port: number, said: string[], door: Server | null, open: Socket[];

const freePort = () => new Promise<number>((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); }); });
const listening = (s: { listening: boolean; once(e: "listening", f: () => void): unknown }) => new Promise<void>((ok) => (s.listening ? ok() : void s.once("listening", ok)));

/** The app: says how it sees the request, each header asked by its name first, as an app does, then all of them. */
const NAMES = ["host", "forwarded", "x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "x-real-ip", "cf-connecting-ip", "tailscale-user-login"];
const seen = async (r: Request) => Response.json({ byName: Object.fromEntries(NAMES.map((n) => [n, r.headers.get(n)])), url: r.url, headers: Object.fromEntries(r.headers), body: r.method === "POST" ? await r.text() : null });

/** A connection by the door, https begun; `line` null writes none. */
async function through(line: string | null, at = port): Promise<TLSSocket> {
  const raw = connect(at, "127.0.0.1");
  open.push(raw);
  if (line !== null) raw.write(line);
  return new Promise((ok, fail) => {
    const s = tlsConnect({ socket: raw, servername: NAME, rejectUnauthorized: false }, () => ok(s));
    s.on("error", fail);
    raw.on("close", () => fail(new Error("closed")));
  });
}
/** One request on it: its status and its body. */
function ask(s: TLSSocket, { host = `${NAME}:8830`, headers = "", method = "GET", body = "", last = true } = {}): Promise<{ status: number; text: string }> {
  return new Promise((ok) => {
    let text = "";
    const read = (d: Buffer) => {
      text += d;
      const [head, rest] = text.split("\r\n\r\n", 2);
      const size = /content-length: (\d+)/i.exec(head!)?.[1];
      if (rest === undefined || (size && Buffer.byteLength(rest) < Number(size))) return;
      s.off("data", read);
      ok({ status: Number(text.slice(9, 12)), text: rest });
    };
    s.on("data", read);
    s.write(`${method} /x HTTP/1.1\r\nHost: ${host}\r\n${headers}${body ? `Content-Length: ${body.length}\r\n` : ""}Connection: ${last ? "close" : "keep-alive"}\r\n\r\n${body}`);
  });
}
const closed = (s: Socket) => new Promise<string>((ok) => { let got = ""; s.on("data", (d) => (got += d)); s.on("error", () => {}); s.on("close", () => ok(got)); });

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "web-kit-door-"));
  port = await freePort();
  said = [];
  door = null;
  open = [];
});
afterEach(async () => {
  open.forEach((s) => s.destroy());
  if (door?.listening) await new Promise((ok) => door!.close(ok));
  rmSync(folder, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
const start = async (waitMs?: number, idleMs?: number, fetch: (r: Request) => Response | Promise<Response> = seen) => {
  door = openDoor({ fetch, port, folder, say: (l) => said.push(l), waitMs, idleMs });
  await listening(door!);
};

describe("the certificate", () => {
  it("is in the brain's folder, or where its variable says, and the door's port is the app's own", () => {
    expect(certificateFolder({}, "/people/a")).toBe(join("/people/a", ".brain", "private-network"));
    expect(certificateFolder({ BRAIN_HOME: "/b" }, "/people/a")).toBe(join("/b", "private-network"));
    expect(certificateFolder({ BRAIN_TLS_DIR: "/c" }, "/people/a")).toBe("/c");
    expect([doorPort(8830), doorPort(55_535), doorPort(55_536)]).toEqual([18_830, 65_535, 45_536]);
  });

  it("gives its whole names and its end; none without its two files, refused when they do not go together", () => {
    expect(readCertificate(folder)).toBeNull();
    const pair = makeCertificate(["PC.home.example", "*.home.example"]);
    writeFileSync(join(folder, "tls.crt"), pair.cert);
    expect(readCertificate(folder)).toBeNull();
    putCertificate(folder, pair);
    const c = readCertificate(folder)!;
    expect(c.names).toEqual([NAME]);
    expect(c.until.getTime()).toBeGreaterThan(Date.now());
    putCertificate(folder, { cert: pair.cert, key: makeCertificate([NAME]).key });
    expect(() => readCertificate(folder)).toThrow(`the certificate in ${folder} cannot be used: tls.key is another certificate's`);
    writeFileSync(join(folder, "tls.crt"), "nothing");
    expect(() => readCertificate(folder)).toThrow("cannot be used");
  });

  it.skipIf(process.platform === "win32")("says when other accounts can read the key", () => {
    putCertificate(folder, makeCertificate([NAME]));
    expect(keyOpenToOthers(folder)).toBe(false);
    chmodSync(join(folder, "tls.key"), 0o644);
    expect([keyOpenToOthers(folder), keyOpenToOthers(folder, "win32")]).toEqual([true, false]);
  });
});

describe("the https door", () => {
  it("stays shut without a certificate, or with one that cannot be used, and says the latter", () => {
    expect(openDoor({ fetch: seen, port, folder, say: (l) => said.push(l) })).toBeNull();
    expect(said).toEqual([]);
    putCertificate(folder, { cert: makeCertificate([NAME]).cert, key: makeCertificate([NAME]).key });
    expect(openDoor({ fetch: seen, port, folder, say: (l) => said.push(l) })).toBeNull();
    expect(said[0]).toContain("tls.key is another certificate's");
  });

  it("answers over https and says where the request comes from, whatever the visitor wrote", async () => {
    putCertificate(folder, makeCertificate([NAME]));
    await start();
    const s = await through(LINE);
    const forged = "X-Forwarded-For: 127.0.0.1\r\nx-forwarded-proto: http\r\nX-Forwarded-Host: 127.0.0.1\r\nForwarded: for=127.0.0.1\r\nTailscale-User-Login: alice@example\r\nCF-Connecting-IP: 127.0.0.1\r\nX-Real-IP: 127.0.0.1\r\nCookie: a=1\r\n";
    const r = JSON.parse((await ask(s, { headers: forged, last: false })).text);
    expect(r.url).toBe(`https://${NAME}:8830/x`);
    expect(r.headers).toMatchObject({ host: `${NAME}:8830`, cookie: "a=1", "x-forwarded-for": "100.64.0.7", "x-forwarded-proto": "https" });
    expect(r.byName).toEqual({ host: `${NAME}:8830`, forwarded: null, "x-forwarded-for": "100.64.0.7", "x-forwarded-proto": "https", "x-forwarded-host": null, "x-real-ip": null, "cf-connecting-ip": null, "tailscale-user-login": null });
    expect(Object.keys(r.headers).sort()).toEqual(["connection", "cookie", "host", "x-forwarded-for", "x-forwarded-proto"]);
    // The same connection again, with a body.
    expect(JSON.parse((await ask(s, { method: "POST", body: "bread" })).text)).toMatchObject({ body: "bread", headers: { "x-forwarded-for": "100.64.0.7" } });
  });

  it("takes the first line in pieces, together with what follows, and in IPv6", async () => {
    putCertificate(folder, makeCertificate([NAME]));
    await start();
    const raw = connect(port, "127.0.0.1");
    open.push(raw);
    for (const part of ["PROXY TCP6 fd7a:115c", ":a1e0::7 fd7a:115c:a1e0::1 51000 88", "30\r\n"]) {
      raw.write(part);
      await new Promise((ok) => setTimeout(ok, 20));
    }
    const s = await new Promise<TLSSocket>((ok, fail) => { const t = tlsConnect({ socket: raw, servername: NAME, rejectUnauthorized: false }, () => ok(t)); t.on("error", fail); });
    expect(JSON.parse((await ask(s)).text).headers["x-forwarded-for"]).toBe("fd7a:115c:a1e0::7");
  });

  it("answers for no other name: this computer's own above all", async () => {
    putCertificate(folder, makeCertificate([NAME, "localhost", "app.localhost"]));
    await start();
    for (const host of ["127.0.0.1:8830", "localhost:8830", "app.localhost", "[::1]:8830", "other.example", `${NAME}.other.example`]) {
      expect(await ask(await through(LINE), { host })).toEqual({ status: 421, text: "not this address" });
    }
  });

  it("ends a connection that does not say where it comes from", async () => {
    putCertificate(folder, makeCertificate([NAME]));
    await start(80);
    await expect(through(null)).rejects.toThrow();
    for (const line of ["PROXY UNKNOWN\r\n", "PROXY TCP4 localhost 1.1.1.1 1 1\r\n", "GET / HTTP/1.1\r\nHost: 127.0.0.1:8830\r\n\r\n", "P".repeat(200), "PROXY TCP4 1.1"]) {
      const raw = connect(port, "127.0.0.1");
      open.push(raw);
      raw.write(line);
      expect(await closed(raw)).toBe("");
    }
  });

  it("takes a renewed certificate without a restart, and keeps the one before when the new one is broken", async () => {
    putCertificate(folder, makeCertificate([NAME]));
    await start();
    const print = async () => { const s = await through(LINE); const f = s.getPeerCertificate().fingerprint256; s.destroy(); return f; };
    const first = await print();
    expect(await print()).toBe(first);
    const fresh = makeCertificate([NAME]);
    putCertificate(folder, fresh);
    utimesSync(join(folder, "tls.crt"), 1, 1);
    const second = await print();
    expect(second).not.toBe(first);
    writeFileSync(join(folder, "tls.crt"), "half a fi");
    expect(await print()).toBe(second);
    expect(said).toHaveLength(1);
    rmSync(join(folder, "tls.key"));
    expect(await print()).toBe(second);
  });

  it("refuses a chain cut short, at the start and when it is renewed: the app goes on", async () => {
    const pair = makeCertificate([NAME]);
    const cut = { ...pair, cert: pair.cert + makeCertificate([NAME]).cert.slice(0, 120) };
    putCertificate(folder, cut);
    vi.stubEnv("BRAIN_TLS_DIR", folder);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const server = startServer({ fetch: seen, port });
    await listening(server);
    expect(warned.mock.calls[0]![0]).toContain("cannot be used");
    await new Promise((ok) => server.close(ok));
    warned.mockRestore();

    putCertificate(folder, pair);
    await start();
    (await through(LINE)).destroy();
    putCertificate(folder, cut);
    expect((await ask(await through(LINE))).status).toBe(200);
    expect(said).toEqual([expect.stringContaining("cannot be used")]);
  });

  it("ends a connection without a whole request, never one whose answer takes its time", async () => {
    putCertificate(folder, makeCertificate([NAME]));
    await start(undefined, 150, async () => { await new Promise((ok) => setTimeout(ok, 500)); return new Response("slow"); });
    for (const part of [null, "GET /x HTTP/1.1\r\nHost: ", `POST /x HTTP/1.1\r\nHost: ${NAME}\r\nContent-Length: 9\r\n\r\nhalf`]) {
      const s = await through(LINE);
      const over = closed(s);
      if (part) s.write(part);
      await over;
    }
    const s = await through(LINE);
    expect((await ask(s, { last: false })).status).toBe(200);
    await closed(s);
  });

  it("lets an upload that keeps coming take longer than the silence it allows, up to a limit", async () => {
    putCertificate(folder, makeCertificate([NAME]));
    await start(undefined, 200);
    const send = async (pieces: number) => {
      const s = await through(LINE);
      const over = closed(s);
      s.write(`POST /x HTTP/1.1\r\nHost: ${NAME}\r\nConnection: close\r\nContent-Length: ${pieces}\r\n\r\n`);
      for (let i = 0; i < pieces && !s.destroyed; i++) {
        s.write("a");
        await new Promise((ok) => setTimeout(ok, 40));
      }
      return over;
    };
    expect(await send(12)).toContain("200 OK");
    expect(await send(60)).toBe("");
  });

  it("waits for an app that has not read a large body yet", async () => {
    putCertificate(folder, makeCertificate([NAME]));
    await start(undefined, 150, async (r) => { await new Promise((ok) => setTimeout(ok, 450)); return new Response(String((await r.arrayBuffer()).byteLength)); });
    const s = await through(LINE);
    const over = closed(s);
    s.write(`POST /x HTTP/1.1\r\nHost: ${NAME}\r\nConnection: close\r\nContent-Length: 3000000\r\n\r\n`);
    s.write(Buffer.alloc(3_000_000, 97));
    expect(await over).toMatch(/3000000$/);
  });

  it("closes at once, with a request half written", async () => {
    putCertificate(folder, makeCertificate([NAME]));
    await start();
    const s = await through(LINE);
    s.write("GET /x HTTP/1.1\r\nHost: ");
    const over = closed(s);
    await new Promise((ok) => door!.close(ok));
    await over;
  });

  it("says a port already taken, and no more", async () => {
    putCertificate(folder, makeCertificate([NAME]));
    const taken = createServer().listen(port, "127.0.0.1");
    await listening(taken);
    const d = openDoor({ fetch: seen, port, folder, say: (l) => said.push(l) })!;
    await vi.waitFor(() => expect(said[0]).toContain("EADDRINUSE"));
    d.close();
    await new Promise((ok) => taken.close(ok));
  });

  it("opens and closes with the app's server, whose own checks hold behind it", async () => {
    putCertificate(folder, makeCertificate([NAME, "stranger.example"]));
    vi.stubEnv("BRAIN_TLS_DIR", folder);
    const routes = new Hono().get("/x", (c) => c.json({ ok: true }));
    const app = buildServer({ routes, port, allowedHosts: [`${NAME}:8830`] });
    const server = startServer({ fetch: app.fetch, port });
    await listening(server);
    let s!: TLSSocket;
    await vi.waitFor(async () => { s = await through(LINE, doorPort(port)); });
    expect(await ask(s)).toEqual({ status: 200, text: '{"ok":true}' });
    expect((await ask(await through(LINE, doorPort(port)), { host: "stranger.example" })).status).toBe(403);
    await new Promise((ok) => server.close(ok));
    await vi.waitFor(async () => await expect(through(LINE, doorPort(port))).rejects.toThrow());
  });
});
