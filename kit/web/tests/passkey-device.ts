// A device that holds passkeys, for the tests: it makes and uses real ES256 keys and answers as navigator.credentials
// does, so that the page's helper, the routes and the real @simplewebauthn/server are tested together (no browser).
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest();
const buffer = (b: Uint8Array): ArrayBuffer => Uint8Array.from(b).buffer;

// The little CBOR an attestation needs: small integers, byte and text strings, maps.
function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
}
type Cbor = number | string | Uint8Array | Map<number | string, Cbor>;
function cbor(v: Cbor): Buffer {
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  return Buffer.concat([head(2, v.length), Buffer.from(v)]);
}

export interface Device {
  create(o: { publicKey: Record<string, unknown> }): Promise<unknown>;
  get(o: { publicKey: Record<string, unknown> }): Promise<unknown>;
}

/** `verifies: false`: a device that does not check its person (no PIN, no fingerprint). */
export function device(origin: string, { verifies = true } = {}): Device {
  const keys: { id: Buffer; key: KeyObject; user: ArrayBuffer; counter: number }[] = [];
  const clientData = (type: string, challenge: ArrayBuffer) => Buffer.from(JSON.stringify({ type, challenge: Buffer.from(challenge).toString("base64url"), origin, crossOrigin: false }));
  const authData = (flags: number, counter: number) => {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    return Buffer.concat([sha(new URL(origin).hostname), Buffer.from([flags | 1 | (verifies ? 4 : 0)]), count]);
  };
  const credential = (id: Buffer, response: Record<string, unknown>) => ({ id: id.toString("base64url"), rawId: buffer(id), type: "public-key", authenticatorAttachment: "platform", getClientExtensionResults: () => ({}), response });

  return {
    async create({ publicKey: o }) {
      const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const jwk = pair.publicKey.export({ format: "jwk" });
      const id = randomBytes(16);
      keys.push({ id, key: pair.privateKey, user: (o.user as { id: ArrayBuffer }).id, counter: 0 });
      const cose = cbor(new Map<number, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
      const data = Buffer.concat([authData(0x40, 0), Buffer.alloc(16), Buffer.from([0, id.length]), id, cose]);
      return credential(id, {
        clientDataJSON: buffer(clientData("webauthn.create", o.challenge as ArrayBuffer)),
        attestationObject: buffer(cbor(new Map<string, Cbor>([["fmt", "none"], ["attStmt", new Map()], ["authData", data]]))),
        getTransports: () => ["internal"],
      });
    },
    async get({ publicKey: o }) {
      const k = keys.at(-1);
      if (!k) throw new Error("no passkey on this device");
      const data = authData(0, ++k.counter);
      const client = clientData("webauthn.get", o.challenge as ArrayBuffer);
      const signature = sign("sha256", Buffer.concat([data, sha(client)]), k.key);
      return credential(k.id, { clientDataJSON: buffer(client), authenticatorData: buffer(data), signature: buffer(signature), userHandle: k.user });
    },
  };
}
