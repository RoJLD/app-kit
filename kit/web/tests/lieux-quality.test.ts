import * as THREE from "three";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQuality, IMAGES, QUALITIES, share, type Effects, type Quality } from "../src/client/lieux-quality.js";
import { createView } from "../src/client/lieux-view.js";
import { FORMAT, readPlace } from "../src/client/lieux.js";

/** three.js but for what needs a graphics card: the reflections' picture. */
const reflected = { texture: new THREE.Texture(), dispose: vi.fn() };
const three = { ...THREE, PMREMGenerator: class { fromScene() { return reflected; } dispose() {} } };

/** A renderer that draws nowhere, and says what it was asked: the images of the scene, each one's weight in the mean, and
 * how many times the mean was put on the screen. */
function screen() {
  let target: unknown = null;
  const drawn: { target: unknown; sun: number[]; background: unknown }[] = [], shares: number[] = [];
  let alpha = 1;
  const renderer = {
    shadowMap: { needsUpdate: false } as { needsUpdate: boolean }, autoClear: true, drawn, shares, shown: 0, watched: null as THREE.Object3D | null,
    getDrawingBufferSize: (v: THREE.Vector2) => v.set(800, 400), getRenderTarget: () => target, setRenderTarget: (t: unknown) => { target = t; },
    getClearAlpha: () => alpha, setClearAlpha: (a: number) => { alpha = a; },
    render: vi.fn((what: THREE.Scene | THREE.Mesh<THREE.BufferGeometry, THREE.Material>, _camera: THREE.Camera) => {
      if ("isMesh" in what) { if (target) shares.push(what.material.blendAlpha); else renderer.shown += 1; return; }
      if (what.children.length) drawn.push({ target, sun: renderer.watched?.position.toArray() ?? [], background: what.background });
    }),
  };
  return renderer;
}
/** The real corners' pass, but its drawing. */
class Corners extends GTAOPass { override render() {} }
const effects = { GTAOPass: Corners } as unknown as Effects;

function room(given: Effects | null = effects) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, 2, 0.1, 100), sun = new THREE.DirectionalLight(), even = new THREE.HemisphereLight("#fff", "#999", 2), renderer = screen();
  sun.position.set(10, 40, 5); sun.shadow.mapSize.setScalar(1024); renderer.watched = sun;
  const map = new THREE.Texture(), floor = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map, roughness: 0.62 })), plain = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ roughness: 0.9 }));
  const lawn = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map })), glass = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ transparent: true }));
  floor.userData.part = "floor"; lawn.userData.flat = true;
  scene.add(floor, plain, lawn, glass, sun, sun.target, even);
  return { scene, camera, sun, even, renderer, map, floor, plain, lawn, glass, quality: createQuality(three, { renderer, scene, camera, sun, even, effects: given }) };
}

describe("the levels", () => {
  it("leaves the image as the app made it at « leger », the level it opens on", () => {
    const { scene, camera, sun, even, renderer, floor, quality } = room();
    quality.light();
    quality.matter();
    quality.draw();
    expect([quality.name, quality.refine(), sun.shadow.mapSize.x, even.intensity, scene.environment, floor.material.bumpMap, floor.material.roughness]).toEqual(["leger", false, 1024, 2, null, null, 0.62]);
    expect(renderer.render).toHaveBeenCalledExactlyOnceWith(scene, camera);
  });

  it("gives relief, shine and reflections at « equilibre », and takes them all back", () => {
    const { scene, sun, even, map, floor, plain, lawn, quality } = room();
    quality.light();
    quality.set("equilibre");
    expect([floor.material.bumpMap, floor.material.roughness, plain.material.bumpMap, plain.material.roughness, lawn.material.bumpMap]).toEqual([map, 0.42, null, 0.9, null]);
    expect([scene.environment, sun.shadow.mapSize.x]).toEqual([reflected.texture, 2048]);
    expect(scene.environmentIntensity).toBeCloseTo(share(2).around, 9);
    expect(even.intensity).toBeCloseTo(share(2).even, 9);
    even.intensity = 1; // the app lights the scene again
    quality.light();
    expect(even.intensity).toBeCloseTo(share(1).even, 9);
    expect(scene.environmentIntensity).toBeCloseTo(share(2).around / 2, 9); // the reflections go down with it
    quality.draw();
    expect(quality.refine()).toBe(false);
    quality.set("leger");
    expect([floor.material.bumpMap, floor.material.roughness, scene.environment, scene.environmentIntensity, even.intensity, sun.shadow.mapSize.x]).toEqual([null, 0.62, null, 1, 1, 1024]);
  });

  it("never makes the app's own shadows coarser, and refuses a level it does not know", () => {
    const { sun, quality } = room();
    sun.shadow.mapSize.setScalar(8192);
    const own = createQuality(three, { ...room(), sun, effects });
    own.set("equilibre");
    expect(sun.shadow.mapSize.x).toBe(8192);
    expect(() => quality.set("ultra" as Quality)).toThrow(RangeError);
    expect(() => quality.set("toString" as Quality)).toThrow(RangeError);
    expect(Object.keys(QUALITIES)).toEqual(["leger", "equilibre", "beau"]);
  });

  it("reaches what was added since, once told", () => {
    const { scene, map, quality } = room();
    quality.set("equilibre");
    const late = new THREE.Mesh(new THREE.BoxGeometry(), [new THREE.MeshStandardMaterial({ map }), new THREE.MeshStandardMaterial()]);
    scene.add(late);
    quality.matter();
    expect(late.material[0]!.bumpMap).toBe(map);
  });
});

describe("« beau »", () => {
  it("draws at once, then refines to an even mean of its images, and puts the sun and the camera back", () => {
    const { scene, camera, sun, renderer, glass, quality } = room(), sky = new THREE.Color("#abc");
    scene.background = sky;
    quality.set("beau");
    quality.draw();
    expect(renderer.shown).toBe(1);
    let more = 0;
    while (quality.refine()) more += 1;
    expect(more).toBe(IMAGES - 2);
    expect(renderer.shown).toBe(IMAGES);
    expect(renderer.shares).toEqual(Array.from({ length: IMAGES }, (_, i) => 1 / (i + 1)));
    // The sky is never in the mean, so never in the tone mapping: the renderer draws it itself, as at the other levels.
    expect(new Set(renderer.drawn.map((d) => d.background))).toEqual(new Set([null]));
    expect([scene.background, renderer.getClearAlpha(), renderer.autoClear, renderer.getRenderTarget()]).toEqual([sky, 1, true, null]);
    const suns = renderer.drawn.map((d) => d.sun);
    expect(suns[0]).toEqual([10, 40, 5]);
    expect(new Set(suns.map(String)).size).toBe(IMAGES);
    for (const at of suns) expect(new THREE.Vector3(...(at as [number, number, number])).distanceTo(sun.position)).toBeLessThan(0.016 * sun.position.length());
    expect([sun.position.toArray(), camera.view?.enabled ?? false, glass.visible, quality.refine()]).toEqual([[10, 40, 5], false, true, false]);
    quality.draw(); // something moved: from the start again
    expect(renderer.shares.at(-1)).toBe(1);
    expect(quality.refine()).toBe(true);
  });

  it("is « equilibre » for an app that has not given the effects", () => {
    const { scene, camera, renderer, quality } = room(null);
    quality.set("beau");
    quality.draw();
    expect([quality.name, quality.level.corners, quality.refine()]).toEqual(["beau", false, false]);
    expect(renderer.render).toHaveBeenCalledExactlyOnceWith(scene, camera);
  });

  it("takes three.js's own pass", () => {
    const { quality } = room({ GTAOPass });
    quality.set("beau");
    quality.dispose();
    expect(quality.name).toBe("leger");
  });
});

describe("the view", () => {
  const place = readPlace({ format: FORMAT, id: "p", nom: "Essai", rooms: [{ id: "a", nom: "a", usage: "salon", x: 0, y: 0, w: 4, h: 3 }], walls: [], windows: [], doors: [], items: [{ id: "s", nom: "Table", categorie: "table", x: 2, y: 1, w: 1, d: 1, h: 0.7, angle: 0 }] });
  let frames: (() => void)[] = [];
  beforeEach(() => {
    frames = [];
    const context: object = new Proxy({}, { get: (_t, k) => (String(k).startsWith("create") ? () => ({ addColorStop() {} }) : () => undefined), set: () => true });
    vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => context }) });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", (i: number) => { if (i) frames[i - 1] = () => undefined; });
  });
  afterEach(() => vi.unstubAllGlobals());
  const view = (options: object) => {
    const canvas = { classList: { add() {} }, setAttribute() {}, addEventListener() {}, remove() {} };
    const renderer = { ...screen(), domElement: canvas, setPixelRatio: vi.fn(), setSize: vi.fn(), dispose: vi.fn() };
    return { renderer, v: createView(three, { clientWidth: 800, clientHeight: 400, appendChild() {} } as unknown as HTMLElement, { renderer, ...options }) };
  };

  it("asks for no frame unless it refines, and stops once it has", () => {
    const { renderer, v } = view({ dressed: true, effects });
    v.update(place);
    expect([v.quality(), renderer.drawn.length, frames.length]).toEqual(["leger", 1, 0]);
    expect(v.quality("beau")).toBe("beau");
    for (let i = 0; i < frames.length; i += 1) frames[i]!();
    expect(renderer.drawn.length).toBe(1 + IMAGES);
    const asked = frames.length;
    v.zoom(0.9); // it starts again
    expect(frames.length).toBe(asked + 1);
    v.dispose();
    frames.at(-1)!();
    expect(renderer.drawn.length).toBe(2 + IMAGES);
  });

  it("opens at the level said, plain or dressed", () => {
    for (const dressed of [false, true]) {
      const { renderer, v } = view({ dressed, quality: "equilibre" });
      v.update(place);
      v.highlight("s");
      expect(v.quality()).toBe("equilibre");
      expect((renderer.render.mock.calls.at(-1)![0] as THREE.Scene).environment).toBe(reflected.texture);
    }
  });
});
