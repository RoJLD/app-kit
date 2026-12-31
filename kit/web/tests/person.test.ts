// @vitest-environment happy-dom
// A person's body (client/person.js) and its traits: in a look, in an avatar, in the panel. The real shapes are the app's; here a
// small body of tubes stands for them, with the same bones and the same file.
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { AvatarError, allureOf, apart, FORMAT, readAvatar } from "../src/client/avatar.js";
import { AIDS, bodyOf, BUILD, FACE, GESTURE_NAMES, HAIR, LEGS, LOOKS, lookOf, TRAITS, traitsFull, traitsOf, WORN } from "../src/client/characters-core.js";
import { CHARACTER_TEXT, lookPanel } from "../src/client/characters-look.js";
import { createPersons, DATA } from "../src/client/person.js";

type P3 = [number, number, number];
/** Tubes along each limb, two eyes and a mouth, in the file's own axes: x its left, y backwards, z up. */
function dummy() {
  const at: Record<string, P3> = { bassin: [0, 0, 0.93], ventre: [0, 0, 1.05], torse: [0, 0, 1.2], cou: [0, 0, 1.45], tete: [0, 0, 1.53] }, up: [string, string | null][] = [["bassin", null], ["ventre", "bassin"], ["torse", "ventre"], ["cou", "torse"], ["tete", "cou"]];
  for (const [c, s] of [["G", 1], ["D", -1]] as const) {
    Object.assign(at, { [`epaule${c}`]: [0.04 * s, 0, 1.4], [`bras${c}`]: [0.17 * s, 0, 1.38], [`avant${c}`]: [0.35 * s, 0, 1.2], [`main${c}`]: [0.52 * s, 0, 1.03], [`doigts${c}`]: [0.59 * s, 0, 0.96], [`bouts${c}`]: [0.62 * s, 0, 0.93], [`cuisse${c}`]: [0.09 * s, 0, 0.88], [`jambe${c}`]: [0.1 * s, 0, 0.47], [`pied${c}`]: [0.1 * s, 0, 0.08], [`orteils${c}`]: [0.1 * s, -0.12, 0.03] });
    up.push([`epaule${c}`, "torse"], [`bras${c}`, `epaule${c}`], [`avant${c}`, `bras${c}`], [`main${c}`, `avant${c}`], [`doigts${c}`, `main${c}`], [`bouts${c}`, `doigts${c}`], [`cuisse${c}`, "bassin"], [`jambe${c}`, `cuisse${c}`], [`pied${c}`, `jambe${c}`], [`orteils${c}`, `pied${c}`]);
  }
  const names = up.map((u) => u[0]), points: P3[] = [], faces: number[] = [], bone: number[] = [], comp: number[] = [], red: number[] = [];
  const tube = (a: P3, b: P3, r: number, of: number, part = 0, mouth = false) => {
    const o = points.length, d = new THREE.Vector3(...b).sub(new THREE.Vector3(...a)), u = d.clone().cross(new THREE.Vector3(0.3, 1, 0.1)).normalize(), v = d.clone().cross(u).normalize();
    for (let y = 0; y <= 6; y++) for (let x = 0; x < 8; x++) {
      const p = new THREE.Vector3(...a).addScaledVector(d, y / 6).addScaledVector(u, r * Math.cos(x * 0.7854)).addScaledVector(v, r * Math.sin(x * 0.7854)); points.push(p.toArray() as P3); bone.push(of); comp.push(part); red.push(mouth ? 255 : 0);
      if (y < 6) { const i = o + y * 8 + x, j = o + y * 8 + ((x + 1) % 8); faces.push(i, j, i + 8, j, j + 8, i + 8); }
    }
  };
  const end: Record<string, P3> = { tete: [0, 0, 1.75], bouts: [0.65, 0, 0.9], orteils: [0.1, -0.2, 0.02] };
  up.forEach(([n], i) => { const s = n.endsWith("D") && i > 4 ? -1 : 1, child = up.find((u) => u[1] === n)?.[0], e = child ? at[child]! : end[n] ?? end[n.slice(0, -1)]!; tube(at[n]!, child ? e : [e[0] * s, e[1], e[2]], n === "tete" ? 0.085 : n.startsWith("orteils") ? 0.02 : i < 4 ? 0.12 : 0.04, i); });
  for (const [s, part] of [[1, 2], [-1, 3]] as const) tube([0.032 * s, -0.07, 1.63], [0.032 * s, -0.08, 1.63], 0.012, 4, part);
  tube([-0.02, -0.088, 1.565], [0.02, -0.088, 1.565], 0.006, 4, 0, true);
  const N = points.length, all = [...points, ...names.map((n) => at[n]!)], K = all.length * 3, meta: Record<string, { o: number; n: number; t: string; q?: number }> = {}, blobs: Uint8Array[] = []; let size = 0;
  const put = (k: string, a: Int16Array | Uint16Array | Int8Array | Uint8Array, t: string) => { const b = new Uint8Array(a.buffer), pad = new Uint8Array((4 - (b.length % 4)) % 4); meta[k] = { o: size, n: a.length, t }; blobs.push(b, pad); size += b.length + pad.length; };
  put("moy", Int16Array.from(all.flat(), (x) => Math.round(x * 15000)), "int16"); meta["moy"]!.q = 1 / 15000;
  put("h", Int16Array.from({ length: K }, (_, i) => (i % 3 === 2 ? all[Math.floor(i / 3)]![2] * 10000 : 0)), "int16"); put("l", new Int8Array(0), "int8");
  put("nez-large+i", new Uint16Array([0, 1]), "uint16"); put("nez-large+d", new Int8Array([100, 0, 0, 100, 0, 0]), "int8");
  put("f", Uint16Array.from(faces), "uint16"); put("si", Uint8Array.from(bone.flatMap((b) => [b, 0, 0, 0])), "uint8"); put("sw", Uint8Array.from(bone.flatMap(() => [255, 0, 0, 0])), "uint8"); put("comp", Uint8Array.from(comp), "uint8"); put("m_levres", Uint8Array.from(red), "uint8");
  const bytes = new Uint8Array(size); let o = 0; for (const b of blobs) { bytes.set(b, o); o += b.length; }
  // One shape alone: the height. The grid's last axis is small, then tall.
  return { info: { format: DATA, sommets: N, points: all.length, rang: 1, fin: 1, ech: [1e-5], os: up, scores: Array.from({ length: 108 }, (_, i) => [i % 2 ? 2 : -4]), det: { "nez-large+": 1e-5 }, meta }, bytes: bytes.buffer };
}
const shapes = dummy(), at = { x: 1, y: 2, dir: 0, sit: 0, up: 0, seat: 0.45, step: 0, stride: 0 };
const come = async (options = {}) => { const ready = vi.fn(), all = createPersons(THREE, { data: async () => shapes, ready, ...options }); return { all, ready }; };

describe("the traits", () => {
  it("keep what can be read, in its bounds, and a detail this kit does not know", () => {
    expect(traitsOf({ age: 200, genre: "f", muscle: 0.3, yeux: "#ABCDEF", visage: { "nez-large": 4, plus: -0.2, joues: 0, "Pas un nom": 1 } })).toEqual({ age: 80, muscle: 0.3, yeux: "#abcdef", visage: { "nez-large": 1, plus: -0.2 } });
    for (const no of [null, undefined, 4, [], {}, { age: "vieux" }]) expect(traitsOf(no)).toBe(null);
    expect("traits" in lookOf({ traits: { age: "x" } })).toBe(false);
    expect(lookOf({ traits: { age: 40 } }).traits).toEqual({ age: 40 });
  });
  it("are guessed from the look where it says nothing", () => {
    const of = (id: string) => traitsFull(lookOf(LOOKS.find((l) => l.id === id)!.allure));
    expect(of("enfant").age).toBe(10); expect(of("grand-mere")).toMatchObject({ age: 68, genre: 0.95 }); expect(of("bourgeois").gras).toBeGreaterThan(0.8);
    expect(traitsFull(lookOf({ hanches: 0.7, traits: { genre: 0.1 } })).genre).toBe(0.1);
    expect([10, 25, 80].map((age) => bodyOf(lookOf({ traits: { age } })).age)).toEqual([0, 0.5, 1]);
  });
  it("belong to the person in an avatar: they stay when the outfit changes, and one without them reads as before", () => {
    const look = { ...lookOf(null), traits: { age: 40, visage: { joues: 0.5, inconnu: 0.1 } } }, a = readAvatar({ format: FORMAT, ...apart(look), tenues: [] });
    expect(a.corps.traits).toEqual(look.traits); expect(allureOf(a).traits).toEqual(look.traits); expect("traits" in a.tenue).toBe(false);
    expect("traits" in readAvatar({ format: FORMAT, ...apart(lookOf(null)), tenues: [] }).corps).toBe(false);
    for (const traits of [4, { age: 5 }, { genre: "f" }, { yeux: "bleu" }, { visage: { joues: 2 } }, { visage: [1] }]) expect(() => readAvatar({ ...a, corps: { ...a.corps, traits } })).toThrow(AvatarError);
  });
});

describe("the body", () => {
  it("wears every look and takes every gesture, standing, walking or seated, without a lost number", async () => {
    const { all, ready } = await come(), looks = [...LOOKS.map((l) => l.allure), ...HAIR.map((forme) => ({ cheveux: { forme, couleur: "#2a1c1c" }, porte: WORN })), ...LEGS.map((forme) => ({ bas: { forme, couleur: "#2a1c1c" }, traits: { visage: { "nez-large": 1, inconnu: 1 } } }))];
    const first = all.character(null, "#2f6fb0", 0); first.poseAt(at, { t: 0 }); expect(first.real).toBe(false);
    await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
    for (const l of looks) {
      const one = all.character(l, "#2f6fb0", 0);
      for (const nom of GESTURE_NAMES) for (const q of [at, { ...at, stride: 1, step: 2 }, { ...at, sit: 1 }]) {
        one.poseAt(q, { t: 1, speaking: true, gesture: { nom, main: "gauche", s: 0 } });
        const numbers: number[] = []; one.group.traverse((o: THREE.Object3D) => { numbers.push(...o.position.toArray(), ...o.quaternion.toArray()); });
        expect(numbers.every(Number.isFinite), `${JSON.stringify(l)} ${nom}`).toBe(true);
      }
      expect(one.real).toBe(true);
      one.group.traverse((o: THREE.Object3D) => { const p = (o as THREE.Mesh).geometry?.attributes["position"]; if (o.visible && p) expect((p.array as Float32Array).every(Number.isFinite), JSON.stringify(l)).toBe(true); });
      one.dispose();
    }
    all.dispose();
  });
  it("is the drawn character when it is not wanted, not read, or not of this format", async () => {
    const lost = vi.fn(), data = vi.fn(async () => shapes), wanted = { is: false };
    const off = createPersons(THREE, { data, real: () => wanted.is }), one = off.character(null, "#2f6fb0", 0); one.poseAt(at, { t: 0 }); expect(data).not.toHaveBeenCalled();
    wanted.is = true; await vi.waitFor(() => { one.poseAt(at, { t: 0 }); expect(one.real).toBe(true); });
    const heads = () => { const s: number[] = []; one.group.traverse((o: THREE.Object3D) => { if ((o as THREE.Bone).isBone) s.push(...o.position.toArray()); }); return s; };
    wanted.is = false; one.poseAt(at, { t: 0 }); expect(one.real).toBe(false); const again = heads();
    const plain = createPersons(THREE, { data, real: () => false }).character(null, "#2f6fb0", 0); plain.poseAt(at, { t: 0 }); const said: number[] = []; plain.group.traverse((o: THREE.Object3D) => { if ((o as THREE.Bone).isBone) said.push(...o.position.toArray()); }); expect(again).toEqual(said);
    for (const bad of [async () => { throw new Error("404"); }, async () => ({ ...shapes, info: { ...shapes.info, format: "person/v9" } })]) { lost.mockClear(); const p = createPersons(THREE, { data: bad, lost }).character(null, "#2f6fb0", 0); p.poseAt(at, { t: 0 }); await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce()); p.poseAt(at, { t: 0 }); expect(p.real).toBe(false); }
  });
});

describe("the panel", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const three = () => new Promise<never>(() => undefined);
  it("has no trait without a body to show them on", () => { expect(lookPanel({ own: "#2f6fb0", onChange: () => {}, three }).el.querySelectorAll("details")).toHaveLength(1); });
  it("sets a trait, keeps the others, and puts all of them back", () => {
    const heard = vi.fn(), panel = lookPanel({ allure: { taille: 1.8, traits: { muscle: 0.9 } }, own: "#2f6fb0", onChange: heard, three, person: { data: async () => shapes } });
    const [, build, face] = [...panel.el.querySelectorAll("details")] as HTMLElement[], slides = [...face!.querySelectorAll("input")] as HTMLInputElement[];
    expect(build!.querySelectorAll("input[type=range]")).toHaveLength(Object.keys(TRAITS).length + BUILD.length); expect(slides).toHaveLength(FACE.length);
    slides[0]!.value = "0.5"; slides[0]!.dispatchEvent(new Event("change")); expect(heard).toHaveBeenLastCalledWith({ taille: 1.8, traits: { muscle: 0.9, visage: { [FACE[0]!]: 0.5 } } });
    ([...panel.el.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => b.textContent === CHARACTER_TEXT["traits.reset"])!.click(); expect(heard).toHaveBeenLastCalledWith({ taille: 1.8 });
    panel.stop();
  });
  it("every trait has its words", () => {
    const keys = [...Object.keys(TRAITS).map((k) => `traits.${k}`), ...[...FACE, ...BUILD].map((k) => `trait.${k}`), "traits.yeux", "years", "corps", "visage"]; expect(keys.filter((k) => !CHARACTER_TEXT[k])).toEqual([]); expect(AIDS).toHaveLength(2);
  });
});
