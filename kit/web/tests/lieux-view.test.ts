import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildModel, FORMAT, type Place } from "../src/client/lieux.js";
import { buildScene, cameraPosition, createView, dragOrbit, initialOrbit, PHI_MAX, PHI_MIN, RAD_MAX, RAD_MIN, zoomOrbit } from "../src/client/lieux-view.js";

const place: Place = {
  format: FORMAT, id: "p", nom: "Essai", walls: [],
  rooms: [{ id: "a", nom: "a", usage: "salon", x: 0, y: 0, w: 4, h: 4, forme: [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]] }, { id: "s", nom: "s", x: 5, y: 0, w: 2, h: 2, murs: false }],
  windows: [{ id: "w", roomId: "a", mur: "n", arete: 0, pos: 0.5, largeur: 1 }],
  doors: [{ id: "d", roomId: "a", mur: "w", arete: 5, pos: 0.5, largeur: 0.8, kind: "porte" }],
  items: [{ id: "c", roomId: "a", nom: "Banc", categorie: "banc", x: 1, y: 3, w: 1.6, d: 0.4, h: 0.5, angle: 90 }],
};
type Mesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
const parts = (group: THREE.Group, part: string) => group.children.filter((o) => o.userData.part === part) as Mesh[];

describe("the camera", () => {
  it("opens on the whole place, turns and zooms within bounds", () => {
    const o = initialOrbit({ center: { x: 2, z: 1 }, size: 8 });
    expect(o).toMatchObject({ rad: expect.closeTo(15.6, 9), cx: 2, cz: 1 });
    expect(cameraPosition({ th: 0, ph: Math.PI / 2, rad: 10, cx: 1, cz: 1 }).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([1, 0, 11]);
    expect(dragOrbit(o, 100, 0).th).toBeCloseTo(o.th - 0.8, 9);
    expect([dragOrbit(o, 0, 9999).ph, dragOrbit(o, 0, -9999).ph]).toEqual([PHI_MIN, PHI_MAX]);
    expect([zoomOrbit(o, 99).rad, zoomOrbit(o, 0.01).rad]).toEqual([RAD_MAX, RAD_MIN]);
  });
});

describe("buildScene, with the real three.js", () => {
  const group: THREE.Group = buildScene(THREE, buildModel(place), { itemColor: () => "#ff0000" });
  group.updateMatrixWorld(true);
  const span = (m: Mesh) => { const b = new THREE.Box3().setFromObject(m); return [b.min, b.max].map((v) => v.toArray().map((n) => Math.round(n * 100) / 100)); };

  it("lays an L's floor on the plan, y down the plan becoming z", () => {
    const [floor] = parts(group, "floor");
    expect(span(floor!)).toEqual([[0, 0, 0], [4, 0, 4]]);
    const inside = (x: number, z: number) => new THREE.Raycaster(new THREE.Vector3(x, 5, z), new THREE.Vector3(0, -1, 0)).intersectObject(floor!).length > 0;
    expect([inside(1, 3), inside(3, 1), inside(3, 3)]).toEqual([true, true, false]);
  });

  it("stands an item at its place, its size and its angle", () => {
    const [bench] = parts(group, "item");
    expect(bench!.userData.itemId).toBe("c");
    expect(span(bench!)).toEqual([[0.8, 0, 2.2], [1.2, 0.5, 3.8]]); // turned a quarter
    expect(bench!.material.color.getHexString()).toBe("ff0000");
  });

  it("turns an item clockwise seen from above", () => {
    const [turned] = parts(buildScene(THREE, buildModel({ ...place, items: [{ ...place.items[0]!, angle: 30 }] })), "item");
    const right = new THREE.Vector3(1, 0, 0).applyEuler(turned!.rotation);
    expect([right.x > 0, right.z > 0]).toEqual([true, true]); // its right side goes down the plan
  });

  it("draws the door, the glass and a hidden ceiling over the walled room alone", () => {
    expect([parts(group, "door"), parts(group, "glass"), parts(group, "ceiling"), parts(group, "ground")].map((l) => l.length)).toEqual([1, 1, 1, 1]);
    expect([parts(group, "glass")[0]!.castShadow, parts(group, "wall")[0]!.castShadow, parts(group, "ceiling")[0]!.castShadow]).toEqual([false, true, true]);
  });
});

describe("createView", () => {
  const listeners = new Map<string, (e: unknown) => void>();
  const canvas = {
    classList: { add: vi.fn() }, setAttribute: vi.fn(), setPointerCapture: vi.fn(), remove: vi.fn(),
    addEventListener: (type: string, f: (e: unknown) => void) => { listeners.set(type, f); },
  };
  const renderer = { domElement: canvas, shadowMap: {}, setPixelRatio: vi.fn(), setSize: vi.fn(), render: vi.fn(), dispose: vi.fn() };
  const stage = { clientWidth: 800, clientHeight: 400, appendChild: vi.fn() };
  const observer = { observe: vi.fn(), disconnect: vi.fn() };
  let resized = () => {};
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("ResizeObserver", class { constructor(f: () => void) { resized = f; } observe = observer.observe; disconnect = observer.disconnect; });
  });
  afterEach(() => vi.unstubAllGlobals());
  const pointer = (type: string, pointerId: number, clientX: number, clientY: number) => listeners.get(type)!({ pointerId, clientX, clientY });
  const orbits: { th: number; ph: number; rad: number }[] = [];
  const view = () => { orbits.length = 0; return createView(THREE, stage as unknown as HTMLElement, { renderer, onRender: (o) => { orbits.push(o); } }); };
  const scene = () => renderer.render.mock.calls.at(-1)![0] as THREE.Scene;

  it("draws on demand, with the sun given, and the app's own meshes", () => {
    const v = view();
    resized();
    expect(renderer.render).not.toHaveBeenCalled(); // nothing to draw yet
    v.update(place, { sun: { on: true, dir: [0, 1, 0] }, extra: (group) => group.add(new THREE.Object3D()) });
    expect(renderer.render).toHaveBeenCalledTimes(1);
    const light = scene().children.find((o) => o instanceof THREE.DirectionalLight)!;
    expect([light.intensity, light.position.y]).toEqual([2.6, 40]);
    v.update(place, { sun: { on: false, dir: [0, -1, 0] }, dark: true });
    expect([light.intensity, (scene().background as THREE.Color).getHexString()]).toEqual([0, "0d1117"]);
    v.update(place, { dark: true });
    expect((scene().background as THREE.Color).getHexString()).toBe("1b2333");
    v.update(place);
    expect((scene().background as THREE.Color).getHexString()).toBe("e8f0ff");
    expect(scene().children.filter((o) => o instanceof THREE.Group)).toHaveLength(1); // the old one is gone
  });

  it("turns with one finger, zooms with two, the wheel and the buttons, and keeps the camera on an update", () => {
    const v = view();
    v.zoom(0.5);
    v.update(place);
    const first = orbits.at(-1)!;
    pointer("pointermove", 1, 0, 0); // no finger down
    pointer("pointerdown", 1, 0, 0);
    pointer("pointermove", 1, 50, 0);
    expect(orbits.at(-1)!.th).toBeCloseTo(first.th - 0.4, 9);
    pointer("pointerdown", 2, 150, 0);
    pointer("pointermove", 2, 250, 0); // twice as far apart: twice as close
    expect(orbits.at(-1)!.rad).toBeCloseTo(Math.max(RAD_MIN, first.rad / 2), 9);
    pointer("pointerup", 2, 250, 0);
    pointer("pointercancel", 1, 50, 0);
    const turned = orbits.at(-1)!;
    v.update(place);
    expect(orbits.at(-1)).toEqual(turned);
    const preventDefault = vi.fn();
    listeners.get("wheel")!({ deltaY: 1, preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(orbits.at(-1)!.rad).toBeCloseTo(turned.rad * 1.1, 9);
    listeners.get("wheel")!({ deltaY: -1, preventDefault });
    v.zoom(2);
    expect(orbits.at(-1)!.rad).toBeCloseTo(turned.rad * 1.1 * 0.9 * 2, 9);
  });

  it("makes its own canvas and renderer when none is given, and frees them", () => {
    const made = vi.fn(function () { return renderer; });
    vi.stubGlobal("document", { createElement: () => canvas });
    const v = createView({ ...THREE, WebGLRenderer: made }, stage as unknown as HTMLElement, { label: "La scène" });
    expect(made).toHaveBeenCalledWith({ canvas, antialias: true });
    expect(canvas.setAttribute).toHaveBeenCalledWith("aria-label", "La scène");
    v.dispose();
    v.update(place);
    v.dispose();
    v.render();
    expect([observer.disconnect.mock.calls.length, renderer.dispose.mock.calls.length, renderer.render.mock.calls.length]).toEqual([2, 2, 1]);
  });
});
