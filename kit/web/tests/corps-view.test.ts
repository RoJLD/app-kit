import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decode, type Body, type Part } from "../src/client/corps.js";
import { buildParts, cameraPosition, COLORS, createView, dragOrbit, initialOrbit, orbitToward, PHI_MAX, PHI_MIN, RAD_MAX, RAD_MIN, seenOf, SIDES, zoomOrbit } from "../src/client/corps-view.js";

const UNIT = 16000;

function pack(parts: (Omit<Part, "v" | "f"> & { points: number[][], triangles: number[][] })[]): Body {
  const bytes: number[] = [];
  const push16 = (n: number) => { bytes.push(n & 255, (n >> 8) & 255); };
  for (const p of parts) {
    for (const [x, y, z] of p.points) for (const v of [x, y, z]) push16(Math.round(v! * UNIT));
    for (const t of p.triangles) for (const i of t) push16(i);
  }
  return { unit: UNIT, parts: parts.map(({ points, triangles, ...rest }) => ({ ...rest, v: points.length, f: triangles.length * 3 })), data: Buffer.from(Uint8Array.from(bytes)).toString("base64") };
}

/** A wedge of a right shoulder, and a piece on the midline: 1.4 m to 1.5 m up. */
const wedge = (x: number, y: number) => [[x, y, 0], [x - 0.04, y, 0], [x, y + 0.1, 0], [x, y, 0.04]];
const faces = [[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]];
const layer = () => decode(pack([
  { n: "Deltoïde", en: "Deltoid muscle", r: 1, g: "Épaule", k: "deltoide", d: 1, points: wedge(-0.16, 1.4), triangles: faces },
  { n: "Grand droit de l’abdomen", en: "Rectus abdominis muscle", g: "Abdomen", points: wedge(0.02, 1.0), triangles: faces },
]));

type Mesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
const box = (m: THREE.Object3D) => { const b = new THREE.Box3().setFromObject(m); return [b.min, b.max].map((v) => v.toArray().map((n) => Math.round(n * 1000) / 1000)); };

describe("the camera", () => {
  it("opens in front, turns to a side, drags and zooms within bounds", () => {
    const o = initialOrbit({ height: 1.7, middle: 0.85 });
    expect(o).toMatchObject({ th: 0, ph: 1.45, cy: 0.85, height: 1.7 });
    const [x, y, z] = cameraPosition({ ...o, ph: Math.PI / 2, rad: 1 });
    expect([x, y, z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 0.85, 1.7]); // one height in front
    expect(cameraPosition(initialOrbit({ height: 1.7, middle: 0.85 }, "haut"))[1]).toBeGreaterThan(1.7);
    expect(orbitToward(o, "dos").th).toBe(Math.PI);
    expect(Object.keys(SIDES)).toEqual(["face", "dos", "gauche", "droite", "haut"]);
    expect(dragOrbit(o, 100, 0).th).toBeCloseTo(-0.8, 9);
    expect([dragOrbit(o, 0, 9999).ph, dragOrbit(o, 0, -9999).ph]).toEqual([PHI_MIN, PHI_MAX]);
    expect([zoomOrbit(o, 99).rad, zoomOrbit(o, 0.001).rad]).toEqual([RAD_MAX, RAD_MIN]);
    expect(initialOrbit({ height: 0, middle: 0 }).height).toBe(0.01); // never divides by nothing
  });
});

describe("buildParts, with the real three.js", () => {
  const group = buildParts(THREE, [layer()]);
  group.updateMatrixWorld(true);
  const meshes = group.children as Mesh[];

  it("draws a symmetrical piece twice, the second half mirrored, and names both", () => {
    expect(meshes).toHaveLength(3);
    expect(meshes.map((m) => [m.userData.en, m.userData.side])).toEqual([
      ["Deltoid muscle", "r"], ["Deltoid muscle", "l"], ["Rectus abdominis muscle", null],
    ]);
    expect(box(meshes[0]!)).toEqual([[-0.2, 1.4, 0], [-0.16, 1.5, 0.04]]); // the body's right, x negative
    expect(box(meshes[1]!)).toEqual([[0.16, 1.4, 0], [0.2, 1.5, 0.04]]); // its left half
    expect(box(group)).toEqual([[-0.2, 1, 0], [0.2, 1.5, 0.04]]);
    expect(meshes[0]!.userData).toMatchObject({ n: "Deltoïde", group: "Épaule", key: "deltoide", depth: 1, lit: false });
  });

  it("keeps a mirrored triangle facing outward", () => {
    const normal = (m: Mesh) => { const n = m.geometry.getAttribute("normal"); return [n.getX(0), n.getY(0), n.getZ(0)].map((v) => Math.round(v * 1000) / 1000); };
    const [right, left] = [normal(meshes[0]!), normal(meshes[1]!)];
    expect(left[0]).toBeCloseTo(-right[0]!, 9); // mirrored in x
    expect([left[1], left[2]]).toEqual([right[1], right[2]]); // and not turned inside out
  });

  it("lights what the page is speaking about, and leaves the rest pale and see-through", () => {
    const lit = buildParts(THREE, [layer()], { lit: (p) => p.key === "deltoide" }).children as Mesh[];
    expect(lit.map((m) => [m.material.color.getHex(), Math.round(m.material.opacity * 100), m.material.transparent])).toEqual([
      [COLORS.lit, 100, false], [COLORS.lit, 100, false], [COLORS.pale, 22, true],
    ]);
    expect(lit.map((m) => m.userData.lit)).toEqual([true, true, false]);
    const own = buildParts(THREE, [layer()], { color: () => "#123456", opacity: () => 0.5 }).children as Mesh[];
    expect([own[0]!.material.color.getHexString(), own[0]!.material.opacity]).toEqual(["123456", 0.5]);
  });

  it("measures what is drawn, and an empty group too", () => {
    expect(seenOf(THREE, group)).toEqual({ height: 0.5, middle: 1.25 });
    expect(seenOf(THREE, new THREE.Group())).toEqual({ height: 1.7, middle: 0.85 });
  });
});

describe("createView", () => {
  const listeners = new Map<string, (e: unknown) => void>();
  const canvas = {
    setAttribute: vi.fn(), setPointerCapture: vi.fn(), remove: vi.fn(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
    addEventListener: (type: string, f: (e: unknown) => void) => { listeners.set(type, f); },
    removeEventListener: vi.fn(),
  };
  const renderer = { domElement: canvas, setPixelRatio: vi.fn(), setSize: vi.fn(), render: vi.fn(), dispose: vi.fn() };
  const stage = { clientWidth: 400, clientHeight: 400, appendChild: vi.fn() };
  const observer = { observe: vi.fn(), disconnect: vi.fn() };
  let resized = () => {};
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("ResizeObserver", class { constructor(f: () => void) { resized = f; } observe = observer.observe; disconnect = observer.disconnect; });
  });
  afterEach(() => vi.unstubAllGlobals());
  const orbits: { th: number, rad: number, cy: number }[] = [];
  const view = (options = {}) => { orbits.length = 0; return createView(THREE, stage as unknown as HTMLElement, { renderer, onRender: (o) => { orbits.push(o); }, ...options })!; };
  const pointer = (type: string, clientX: number, clientY: number) => listeners.get(type)!({ pointerId: 1, clientX, clientY });

  it("draws on demand, and frames what it was given", () => {
    const v = view();
    resized();
    expect(renderer.render).not.toHaveBeenCalled(); // nothing to draw yet
    const body = v.show([layer()]);
    expect(body.children).toHaveLength(3);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(v.orbit).toMatchObject({ cy: 1.25, height: 0.5 });
    v.show([layer()], { lit: () => true });
    const scene = renderer.render.mock.calls.at(-1)![0] as THREE.Scene;
    expect(scene.children.filter((o) => o instanceof THREE.Group)).toHaveLength(1); // the old one is gone
    expect(canvas.setAttribute).toHaveBeenCalledWith("aria-label", "Le corps en trois dimensions");
  });

  it("turns with a finger, with the wheel and to a side, and never draws in a loop", () => {
    const v = view();
    v.show([layer()]);
    const first = orbits.at(-1)!;
    pointer("pointermove", 50, 0); // no finger down
    expect(orbits).toHaveLength(1);
    pointer("pointerdown", 0, 0);
    pointer("pointermove", 50, 0);
    expect(orbits.at(-1)!.th).toBeCloseTo(first.th - 0.4, 9);
    pointer("pointerup", 50, 0);
    pointer("pointermove", 999, 0);
    expect(orbits.at(-1)!.th).toBeCloseTo(first.th - 0.4, 9); // the finger is up
    const preventDefault = vi.fn();
    listeners.get("wheel")!({ deltaY: 1, preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(orbits.at(-1)!.rad).toBeCloseTo(first.rad * 1.1, 9);
    listeners.get("wheel")!({ deltaY: -1, preventDefault });
    v.zoom(2);
    expect(orbits.at(-1)!.rad).toBeCloseTo(first.rad * 1.1 / 1.1 * 2, 9);
    v.view("gauche");
    expect(orbits.at(-1)!.th).toBe(SIDES.gauche[0]);
    pointer("pointercancel", 0, 0);
    v.render();
    expect(renderer.render.mock.calls.length).toBe(orbits.length);
  });

  it("names the piece a click hit, and says when a click hit none", () => {
    const hits: (Record<string, unknown> | null)[] = [];
    const v = view({ onPick: (hit: Record<string, unknown> | null) => hits.push(hit) });
    v.show([layer()]);
    v.view("face");
    listeners.get("click")!({ clientX: 200, clientY: 374 }); // where the midline piece is, in a 400 by 400 frame
    expect(hits.at(-1)?.en).toBe("Rectus abdominis muscle");
    listeners.get("click")!({ clientX: 2, clientY: 2 });
    expect(hits.at(-1)).toBeNull();
    v.dispose();
    listeners.get("click")!({ clientX: 200, clientY: 374 }); // nothing left to hit
    expect(hits).toHaveLength(2);
  });

  it("makes its own canvas and renderer when none is given, and says so when WebGL is missing", () => {
    const made = vi.fn(function () { return renderer; });
    vi.stubGlobal("document", { createElement: () => canvas });
    const v = createView({ ...THREE, WebGLRenderer: made } as unknown as typeof THREE, stage as unknown as HTMLElement, { label: "Les muscles", side: "dos" })!;
    expect(made).toHaveBeenCalledWith({ canvas, antialias: true });
    expect(canvas.setAttribute).toHaveBeenCalledWith("aria-label", "Les muscles");
    expect(v.orbit.th).toBe(Math.PI);
    v.show([layer()]);
    v.dispose();
    v.dispose();
    expect([observer.disconnect.mock.calls.length, renderer.dispose.mock.calls.length]).toEqual([2, 2]);
    const none = createView({ ...THREE, WebGLRenderer: function () { throw new Error("no WebGL here"); } } as unknown as typeof THREE, stage as unknown as HTMLElement);
    expect(none).toBeNull();
  });
});
