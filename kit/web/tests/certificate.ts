// A certificate made for a test, signed by its own key: no key in the repo, no program to install.
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const der = (tag: number, ...parts: (Buffer | number[])[]): Buffer => {
  const body = Buffer.concat(parts.map((p) => Buffer.from(p)));
  const n = body.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), body]);
};
const seq = (...parts: Buffer[]) => der(0x30, ...parts);
const time = (d: Date) => der(0x18, Buffer.from(d.toISOString().replace(/[-:T]/g, "").replace(/\.\d+Z$/, "Z")));
const ECDSA_SHA256 = seq(der(0x06, [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]));

/** A pair for `names`, good for `days` from yesterday (negative: already ended). */
export function makeCertificate(names: string[], days = 30): { cert: string; key: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const day = 86_400_000, now = Date.now();
  const who = seq(der(0x31, seq(der(0x06, [0x55, 0x04, 0x03]), der(0x0c, Buffer.from("test")))));
  const alt = seq(...names.map((n) => der(0x82, Buffer.from(n))));
  const body = seq(
    der(0xa0, der(0x02, [2])),
    der(0x02, [1, ...Buffer.from(String(now))]),
    ECDSA_SHA256,
    who,
    seq(time(new Date(now - 90 * day)), time(new Date(now + days * day))),
    who,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, seq(seq(der(0x06, [0x55, 0x1d, 0x11]), der(0x04, alt)))),
  );
  const whole = seq(body, ECDSA_SHA256, der(0x03, [0], sign("sha256", body, privateKey)));
  const cert = `-----BEGIN CERTIFICATE-----\n${whole.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`;
  return { cert, key: privateKey.export({ type: "pkcs8", format: "pem" }) as string };
}

export function putCertificate(folder: string, pair: { cert: string; key: string }): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "tls.crt"), pair.cert);
  writeFileSync(join(folder, "tls.key"), pair.key, { mode: 0o600 });
}
