import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSignIn } from "../src/client/passkey.js";
import { createTrial, type TrialLine } from "../trial/app.ts";
import { drawQr, openTunnel } from "../trial/start.ts";
import { device } from "./passkey-device.ts";

const ORIGIN = "https://essai.example.org";

/** A phone on the trial's page, through the proxy that ends https. */
async function phone() {
  const lines: TrialLine[] = [];
  const trial = await createTrial({ origin: ORIGIN, port: 8999, onLine: (l) => void lines.push(l) });
  const jar = new Map<string, string>();
  const call = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers({ ...Object.fromEntries(new Headers(init.headers)), host: "essai.example.org" });
    if (init.method === "POST" && !headers.has("origin")) headers.set("origin", ORIGIN);
    if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await trial.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }));
    for (const line of res.headers.getSetCookie()) {
      const [name = "", value = ""] = line.split(";")[0]!.split("=");
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    return res;
  };
  const post = async (path: string, body: unknown = {}, headers = {}) => {
    const res = await call(`/api/trial/${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: res.status, ...((await res.json().catch(() => ({}))) as { token?: string; error?: string }) };
  };
  const hash = new URLSearchParams(new URL(trial.address).hash.slice(1));
  return { trial, lines, call, post, invite: hash.get("code")!, link: hash.get("lien")!, ...createSignIn({ fetch: call as typeof fetch, credentials: device(ORIGIN) }) };
}

describe("the sign-in's trial", () => {
  it("gives a lost phone's place and history to the new one, and refuses the old one and the links that ended", async () => {
    const p = await phone();
    const place = async () => {
      const r = await p.call("/api/trial/place");
      return r.ok ? r.json() : r.status;
    };
    await expect(p.register({ displayName: "Essai", invite: "autre" })).rejects.toThrow("Code d'invitation");
    await p.register({ displayName: "Essai", invite: p.invite });
    expect((await p.post("join", { token: p.link })).status).toBe(200);
    expect(await place()).toEqual({ member: "vous", visits: 1 });
    expect(await p.post("open", { token: p.link })).toMatchObject({ status: 410, error: expect.stringContaining("expiré") });
    expect((await p.post("open", { token: (await p.post("ended-link")).token })).status).toBe(410);

    const again = (await p.post("lost")).token;
    expect(await place()).toBe(404);
    expect((await p.post("lost")).status).toBe(401);
    expect((await p.post("open", { token: again })).status).toBe(200);
    await p.signOut();
    await p.register({ displayName: "Essai", invite: p.invite });
    expect((await p.post("join", { token: again })).status).toBe(200);
    expect(await place()).toEqual({ member: "vous", visits: 2 });
    expect((await p.post("join", { token: again })).status).toBe(409);
  });

  it("tells the computer each step, one line whatever the page sends, and takes no other site's write", async () => {
    const p = await phone();
    await p.post("line", { step: "create\u001b[2J", ok: true, detail: "x".repeat(999) });
    expect(p.lines).toEqual([{ step: "create [2J", ok: true, detail: "x".repeat(200) }]);
    expect((await p.post("line", {}, { origin: "https://evil.example" })).status).toBe(403);
    for (const path of ["join", "ended-link", "lost"]) expect((await p.post(path)).status).toBe(401);
  });

  it("serves its page, the kit's helper and the kit's look", async () => {
    const p = await phone();
    for (const path of ["/", "/trial.js", "/trial.css", "/kit/passkey.js", "/ui/tokens.css"]) expect((await p.call(path)).status).toBe(200);
  });

  it("draws an address as a square, dark on light", () => {
    const rows = drawQr(`${ORIGIN}/#code=1`).split("\n");
    expect(new Set(rows.map((r) => r.length)).size).toBe(1);
    expect(rows[0]).toMatch(/^\u001b\[30;107m +\u001b\[0m$/);
  });

  // A stand-in for cloudflared, as a script: Windows runs none without a shell.
  it.skipIf(process.platform === "win32")("reads the tunnel's address once it is connected, and says why it did not open", async () => {
    const fake = (body: string) => {
      const file = join(mkdtempSync(join(tmpdir(), "trial-")), "cloudflared");
      writeFileSync(file, `#!/bin/sh\n${body}\n`);
      chmodSync(file, 0o755);
      return openTunnel(8999, file);
    };
    const open = fake('echo "Requesting new quick Tunnel on https://api.trycloudflare.com" >&2; echo "|  https://a-b-c.trycloudflare.com  |" >&2; echo "INF Registered tunnel connection" >&2; exec sleep 5');
    expect(await open.origin).toBe("https://a-b-c.trycloudflare.com");
    open.process.kill();
    await expect(fake('echo "failed to request quick Tunnel" >&2; exit 1').origin).rejects.toThrow("failed to request quick Tunnel");
    await expect(openTunnel(8999, "/nowhere/cloudflared").origin).rejects.toThrow("n'est pas installé");
  });
});
