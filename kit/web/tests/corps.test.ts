import { describe, expect, it } from "vitest";
import {
  BodyError, bodiesOf, byId, bytesOf, creditsOf, decode, FORMAT, found, layersOf, licencesOf, mirrorX, missingOf, piecesOf,
  readBody, readIndex, type Body, type Index, type Part,
} from "../src/client/corps.js";

const UNIT = 16000;

/** A layer's file from pieces given in metres: the same packing the real layers use. */
function pack(parts: (Omit<Part, "v" | "f"> & { points: number[][], triangles: number[][] })[]): Body {
  const bytes: number[] = [];
  const push16 = (n: number) => { bytes.push(n & 255, (n >> 8) & 255); };
  for (const p of parts) {
    for (const [x, y, z] of p.points) for (const v of [x, y, z]) push16(Math.round(v! * UNIT));
    for (const t of p.triangles) for (const i of t) push16(i);
  }
  return {
    unit: UNIT,
    parts: parts.map(({ points, triangles, ...rest }) => ({ ...rest, v: points.length, f: triangles.length * 3 })),
    data: Buffer.from(Uint8Array.from(bytes)).toString("base64"),
  };
}

/** Float32 keeps 0.2 as 0.20000000298: a position is read to the tenth of a millimetre. */
const round = (a: Float32Array) => [...a].map((v) => Math.round(v * 1e4) / 1e4);

const wedge = (x: number) => [[x, 0, 0], [x + 0.02, 0, 0], [x, 0.1, 0], [x, 0, 0.02]];
const faces = [[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]];
const layer = () => pack([
  { n: "Deltoïde", en: "Deltoid muscle", r: 1, g: "Épaule", k: "deltoide", d: 1, points: wedge(-0.2), triangles: faces },
  { n: "Grand droit de l’abdomen", en: "Rectus abdominis muscle", g: "Abdomen", points: wedge(-0.01), triangles: faces },
]);

const index: Index = {
  version: "2026-01-02",
  couches: [
    { couche: "muscles", nom: "Muscles", corps: "homme", fichier: "muscles.json", pieces: 3,
      credits: [{ source: "Atlas ouvert", licence: "CC BY-SA 4.0", url: "https://example.org/atlas" }, { source: "Pièces de référence", licence: "CC BY 4.0" }],
      manque: { Oreille: ["auriculaire antérieur"], Langue: ["chondroglosse"] } },
    { couche: "os", nom: "Os", corps: "homme", fichier: "os.json", pieces: 2,
      credits: [{ source: "Atlas ouvert", licence: "CC BY-SA 4.0" }], manque: { Oreille: ["étrier"] } },
    { couche: "muscles", nom: "Muscles", corps: "femme", fichier: "femme/muscles.json", pieces: 3,
      credits: [{ source: "Atlas ouvert", licence: "CC BY-SA 4.0" }, { source: "Proportions : gabarit ouvert", licence: "MIT" }] },
  ],
};

describe("a layer's file", () => {
  it("is read, and says what is wrong with it", () => {
    const doc = layer();
    expect(readBody(doc)).toBe(doc);
    expect(readBody({ ...doc, format: FORMAT }).parts).toHaveLength(2);
    expect(bytesOf(doc)).toBe(4 * 6 * 2 + 4 * 3 * 2 * 2);
    expect(piecesOf(doc)).toBe(3);
    expect(() => readBody({ ...doc, format: "lieux/v1" })).toThrow(BodyError);
    expect(() => readBody({ ...doc, unit: 0 })).toThrow(/unit/);
    expect(() => readBody({ ...doc, parts: [] })).toThrow(/at least one piece/);
    expect(() => readBody({ ...doc, parts: [{ ...doc.parts[0]!, f: 7 }] })).toThrow(/multiple of three/);
    expect(() => readBody({ ...doc, parts: [{ ...doc.parts[0]!, en: " " }] })).toThrow(/stable id/);
    expect(readBody({ ...doc, parts: [doc.parts[0]!, { ...doc.parts[1]!, en: doc.parts[0]!.en }] }).parts).toHaveLength(2);
  });

  it("holds a piece in more than one part when an id is said twice, and gathers them", () => {
    const doc = layer();
    const twice = readBody({ ...doc, parts: [doc.parts[0]!, { ...doc.parts[1]!, en: doc.parts[0]!.en }] });
    expect([...byId(twice.parts).keys()]).toEqual(["Deltoid muscle"]); // one ligament drawn in two parts, say
    expect(byId(twice.parts).get("Deltoid muscle")).toHaveLength(2);
    expect([...byId(doc.parts).keys()]).toEqual(["Deltoid muscle", "Rectus abdominis muscle"]);
  });

  it("is decoded into the arrays three.js takes, in metres", () => {
    const { unit, pieces } = decode(layer());
    expect(unit).toBe(UNIT);
    expect(pieces.map((p) => p.en)).toEqual(["Deltoid muscle", "Rectus abdominis muscle"]);
    expect(pieces[0]!).toMatchObject({ n: "Deltoïde", group: "Épaule", key: "deltoide", depth: 1, mirrored: true, source: null });
    expect(pieces[1]!).toMatchObject({ group: "Abdomen", key: null, depth: null, mirrored: false });
    expect(round(pieces[0]!.positions.slice(0, 6))).toEqual([-0.2, 0, 0, -0.18, 0, 0]);
    expect([...pieces[0]!.index.slice(0, 3)]).toEqual([0, 1, 2]);
    expect(pieces[0]!.positions).toHaveLength(12);
  });

  it("refuses a file that is cut, and one whose triangles point past its points", () => {
    const doc = layer();
    expect(() => decode({ ...doc, data: doc.data.slice(0, 20) })).toThrow(/cut or is not this one/);
    const far = pack([{ n: "a", en: "a", points: wedge(0), triangles: [[0, 1, 9]] }]);
    expect(() => decode(far)).toThrow(/point it has not got/);
  });

  it("mirrors a right half in x, each triangle turned the other way", () => {
    const right = decode(layer()).pieces[0]!;
    const left = mirrorX(right);
    expect(round(left.positions.slice(0, 6))).toEqual([0.2, 0, 0, 0.18, 0, 0]);
    expect([...left.positions.filter((_, i) => i % 3 !== 0)]).toEqual([...right.positions.filter((_, i) => i % 3 !== 0)]);
    expect([...left.index.slice(0, 3)]).toEqual([2, 1, 0]);
    expect(round(right.positions.slice(0, 3))).toEqual([-0.2, 0, 0]);
  });
});

describe("the index beside the layers", () => {
  it("is read, and says what is wrong with it", () => {
    expect(readIndex(index)).toBe(index);
    expect(readIndex({ ...index, couches: [{ ...index.couches[0]!, pieces_fichier: 523, note: "le foie entier est là aussi" }] }).couches[0]!.pieces_fichier).toBe(523);
    expect(bodiesOf(index)).toEqual(["homme", "femme"]);
    expect(layersOf(index, "homme").map((l) => l.couche)).toEqual(["muscles", "os"]);
    expect(() => readIndex({ ...index, version: "" })).toThrow(/version/);
    expect(() => readIndex({ ...index, couches: [] })).toThrow(/at least one layer/);
    expect(() => readIndex({ ...index, couches: [{ ...index.couches[0]!, credits: [] }] })).toThrow(/a page shows them/);
    expect(() => readIndex({ ...index, couches: [{ ...index.couches[0]!, fichier: "x.json" }, { ...index.couches[1]!, fichier: "x.json" }] })).toThrow(/share one file/);
  });

  it("gives the credits of the layers loaded, each once, and nothing for a layer not drawn", () => {
    expect(creditsOf(index, ["muscles.json"]).map((c) => c.source)).toEqual(["Atlas ouvert", "Pièces de référence"]);
    expect(creditsOf(index, ["os.json"])).toEqual([{ source: "Atlas ouvert", licence: "CC BY-SA 4.0" }]);
    expect(creditsOf(index, [{ couche: "muscles", corps: "femme" }, "os.json"]).map((c) => c.source))
      .toEqual(["Atlas ouvert", "Proportions : gabarit ouvert"]);
    expect(licencesOf(index, ["muscles.json", "femme/muscles.json"])).toEqual(["CC BY-SA 4.0", "CC BY 4.0", "MIT"]);
    expect(creditsOf(index, [])).toEqual([]);
  });

  it("refuses a layer the index does not name, which would be shown with no credit", () => {
    expect(() => creditsOf(index, ["coeur.json"])).toThrow(/does not name the layer coeur.json/);
    expect(() => found(index, [{ couche: "muscles", corps: "enfant" }])).toThrow(/muscles \(enfant\)/);
  });

  it("gathers what the layers loaded are missing, by group, each name once", () => {
    expect(missingOf(index, ["muscles.json", "os.json"])).toEqual({ Oreille: ["auriculaire antérieur", "étrier"], Langue: ["chondroglosse"] });
    expect(missingOf(index, ["femme/muscles.json"])).toEqual({});
  });
});
