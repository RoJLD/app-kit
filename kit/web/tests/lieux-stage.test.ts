import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blend, curtains, FLOORS, LIGHTS, paints, shining, sideWalls, stageOf, type Dress } from "../src/client/lieux-dress.js";
import { FINISHES, materialOf, objectOf, OBJECTS, USUAL, usualLook } from "../src/client/lieux-objects.js";
import { createLighting, createStage } from "../src/client/lieux-stage.js";
import { createThings, type Shape } from "../src/client/lieux-things.js";
import { createView } from "../src/client/lieux-view.js";
import { FORMAT, readPlace, type Place } from "../src/client/lieux.js";

// A stage of 8 m by 4 seen from the front, with one flat near its back; a home of two rooms with a door between them.
const back = { id: "fond", a: [0, 0.9], b: [8, 0.9], hauteur: 3, epaisseur: 0.06 };
const stage = (more: object = {}): Place => readPlace({ format: FORMAT, id: "p", nom: "Scène", public: ["s"], rooms: [{ id: "plateau", nom: "", x: 0, y: 0, w: 8, h: 4, murs: false }], walls: [back], windows: [], doors: [], items: [], ...more });
const home = readPlace({
  format: FORMAT, id: "h", nom: "Logement", hauteur: 2.4, rooms: [{ id: "a", nom: "a", usage: "salon", x: 0, y: 0, w: 4, h: 3 }, { id: "b", nom: "b", usage: "sdb", x: 4.1, y: 0, w: 3, h: 3 }],
  walls: [], windows: [{ id: "f", roomId: "a", mur: "n", pos: 0.5, largeur: 1.2 }], doors: [{ id: "d", roomId: "a", mur: "e", pos: 0.5, largeur: 0.8, kind: "porte" }],
  items: [{ id: "s", nom: "Canapé", categorie: "sofa", x: 2, y: 1, w: 2, d: 0.9, h: 0.8, angle: 90 }],
});

/** A canvas without a screen: what is drawn on it goes nowhere. */
const canvas = () => {
  const context: object = new Proxy({}, { get: (_t, k) => (k === "createLinearGradient" || k === "createRadialGradient" ? () => ({ addColorStop() {} }) : () => undefined), set: () => true });
  return { width: 0, height: 0, getContext: () => context, classList: { add() {} }, setAttribute() {}, addEventListener() {}, remove() {}, getBoundingClientRect: () => ({ left: 10, top: 20, width: 800, height: 400 }) };
};
beforeEach(() => vi.stubGlobal("document", { createElement: canvas }));
afterEach(() => vi.unstubAllGlobals());

const meshes = (g: THREE.Object3D, part?: string) => { const out: THREE.Mesh[] = []; g.traverse((o) => { if (o instanceof THREE.Mesh && (!part || o.userData.part === part || o.parent?.userData.part === part)) out.push(o); }); return out; };
const groups = (g: THREE.Object3D, part: string) => { const out: THREE.Object3D[] = []; g.traverse((o) => { if (o.userData.part === part) out.push(o); }); return out; };
const size = (o: THREE.Object3D) => { o.updateWorldMatrix(true, true); const b = new THREE.Box3().setFromObject(o); return [...b.min.toArray(), ...b.max.toArray()].map((n) => Math.round(n * 100) / 100 + 0); };

describe("a place seen from the stage", () => {
  it("counts from the middle of the front edge, upstage, and leaves out the walls the audience looks through", () => {
    const room = stage({ walls: [], rooms: [{ id: "r", nom: "", x: 1, y: 2, w: 6, h: 4 }], public: ["s", "e"] }), s = stageOf(room);
    expect([s.w, s.d, s.origin]).toEqual([6, 4, { x: 4, y: 6 }]);
    expect(s.walls.map((w) => w.id)).toEqual(["r:n", "r:w"]);
    // Nobody watches: every wall is there, unless the app says where it is seen from.
    const { public: _p, ...alone } = room;
    void _p;
    expect(stageOf(alone).walls).toHaveLength(4);
    expect(stageOf(alone, { cotes: ["s"] }).walls.map((w) => w.id)).toEqual(["r:n", "r:e", "r:w"]);
    expect(stageOf({ ...alone, rooms: [] })).toMatchObject({ w: 8, d: 6 });
    expect(stageOf({ ...stage(), rooms: [] })).toMatchObject({ w: 8, d: 0 });
  });

  it("places the openings, on a wall, on an edge without one, or where the app says", () => {
    const doors = [{ id: "d", wallId: "fond", pos: 0.25, largeur: 1, kind: "porte" }, { id: "j", roomId: "plateau", mur: "w", pos: 0.5, largeur: 0.9, kind: "porte" }, { id: "x", wallId: "gone", pos: 0.5, largeur: 1, kind: "porte" }];
    const s = stageOf(stage({ doors: doors.slice(0, 2) }));
    expect(s.openings.map((o) => [o.id, o.x, o.y, o.wall])).toEqual([["d", -2, 3.1, "fond"], ["j", -4, 2, null]]);
    const set = stageOf(stage({ doors: doors.slice(0, 2) }), { points: { j: { x: 0.5, y: 1 } } });
    expect([set.openings[1]!.x, set.openings[1]!.y]).toEqual([-3.5, 3]);
    expect(stageOf({ ...stage(), doors: [doors[2] as never] }).openings).toEqual([]);
    // On a wall that is left out, it goes with it; between two rooms it knows both faces.
    expect(stageOf({ ...home, public: ["n"] }).openings.map((o) => o.id)).toEqual(["d"]);
    expect(stageOf(home).openings.find((o) => o.id === "d")!.behind).toEqual(["b:w"]);
  });

  it("gives side walls to a stage that only has the one at the back, and leaves the wings open", () => {
    const of = (p: Place, d?: Dress) => sideWalls(stageOf(p, d), d);
    const sides = of(stage());
    expect(sides.map((s) => [s.a.x, s.b.x])).toEqual([[-4, -4], [4, 4]]);
    for (const s of sides) { expect(s.a.y).toBeCloseTo(3.1); expect(s.b.y).toBeCloseTo(1.4); }
    expect(of(stage({ walls: [{ ...back, a: back.b, b: back.a }] }))).toHaveLength(2);
    expect(of(stage({ walls: [back, { id: "c", a: [8, 0.9], b: [8, 3], hauteur: 3 }] }))).toHaveLength(1);
    expect(of(stage({ doors: [{ id: "d", roomId: "plateau", mur: "w", pos: 0.3, largeur: 1, kind: "porte" }] }))).toHaveLength(1);
    for (const none of [of(stage({ public: ["s", "e"] })), of(stage(), { nu: true }), of(stage(), { dehors: true }), of(stage(), { ronde: true }), of(stage({ walls: [] })), of(home)]) expect(none).toEqual([]);
  });

  it("hangs curtains on a bare stage only", () => {
    const of = (p: Place, d?: Dress) => curtains(stageOf(p, d), d);
    expect(of(stage({ walls: [] }))).toHaveLength(5);
    for (const none of [of(stage()), of(home), of(stage({ walls: [] }), { dehors: true })]) expect(none).toEqual([]);
  });

  it("paints with the light, and with what was chosen", () => {
    expect(blend("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(paints({}, LIGHTS.soir)).toMatchObject({ wall: LIGHTS.soir.wall, floor: LIGHTS.soir.floor });
    const own = paints({ mur: "#336699", sol: "herbe", porte: "#ff0000", dehors: true }, LIGHTS.jour);
    expect(own.wall).toBe(blend("#336699", LIGHTS.jour.wall, 0.14));
    expect(own.floor).toBe(blend(FLOORS.herbe!, LIGHTS.jour.floor, 0.22));
    expect(own.ground).not.toBe(paints({ sol: "herbe" }, LIGHTS.jour).ground);
  });

  it("lights from the lamps, the strongest first", () => {
    const one = (de: string, z = 0) => ({ de, x: 0, y: 1, z, h: 1 }), on = shining([one("chaise"), one("lustre", 2), one("lampadaire")], 2, (o) => o);
    expect(on.map((o) => [o.k, o.z])).toEqual([[1, 0.88], [0.8, 2.35]]);
    expect(shining([one("lampadaire"), one("lampadaire")], 1, (o) => o)).toHaveLength(1);
    expect(shining([one("lampadaire")], 1, () => null)).toEqual([]);
  });
});

describe("the furniture", () => {
  it.each(OBJECTS.map((o) => [o.id, o] as const))("draws %s at its size, each part in a material it names", (_id, o) => {
    const parts = o.parts(o.w, o.d, o.h);
    expect(parts.length).toBeGreaterThan(0);
    for (const p of parts) { expect(o.teintes[p.c], p.c).toBeTruthy(); expect([...p.p, ...p.s].every(Number.isFinite)).toBe(true); expect(p.p[1] - p.s[1] / 2).toBeGreaterThan(-0.2); }
    for (const p of o.parts(o.w * 3, o.d, o.h * 0.5)) expect([...p.p, ...p.s].every(Number.isFinite)).toBe(true);
  });

  it("knows a scan's categories, and draws a plain box for the others", () => {
    for (const id of Object.values(USUAL)) expect(objectOf(id), id).toBeTruthy();
    const of = (categorie: string, h = 1) => usualLook({ categorie, h })?.de ?? null;
    expect([of("bathtub"), of("sofa"), of("chaise"), of("storage"), of("storage", 2), of("fusée")]).toEqual(["baignoire", "canape", "chaise", "commode", "armoire", null]);
    expect([of("table", 0), of("tapis", 0.01), usualLook({})]).toEqual([null, "tapis", null]); // a drawing's rectangle stays a mark
    expect([objectOf("fusée"), usualLook({ categorie: "chair", h: 0.9 })]).toEqual([null, { de: "chaise" }]);
  });

  it("changes a material's colour and finish", () => {
    expect(materialOf({ de: "x", teintes: { bois: "#123456" }, finis: { bois: "metal" } }, "bois", ["#ffffff", 0, 0.5, 1, 0.4])).toEqual({ color: "#123456", metalness: FINISHES.metal![0], roughness: FINISHES.metal![1], lit: true, opacity: 0.4 });
    expect(materialOf({ de: "x" }, "bois")).toEqual({ color: "#a39a8f", metalness: 0, roughness: 0.85, lit: false, opacity: 1 });
  });
});

describe("createThings", () => {
  const thing = { id: "o", w: 2, d: 1, h: 1 };
  it("keeps an item's drawing until its look or its size changes", () => {
    const t = createThings(THREE), a = t.object(thing, { de: "lampadaire" }), was = a.children[0];
    expect(t.object(thing, { de: "lampadaire" }).children[0]).toBe(was);
    expect(t.object({ ...thing, w: 3 }, { de: "lampadaire" })).toBe(a);
    expect(a.children[0]).not.toBe(was);
    const lit = () => meshes(a).map((m) => (m.material as THREE.MeshStandardMaterial).emissiveIntensity);
    t.shine(0.2); t.shine(0.2);
    expect(lit()).toContain(0.2);
    t.forget("o"); t.forget("o");
    expect(t.ids()).toEqual([]);
    expect(meshes(t.object(thing, { de: "bocal" })).some((m) => (m.material as THREE.Material).transparent)).toBe(true);
    expect(size(t.object({ ...thing, id: "u" }, { de: "inconnu" }))).toEqual([-1, 0, -0.5, 1, 1, 0.5]);
    t.dispose();
  });

  it("waits for a shape of the app's own, shares it, and puts a box when it does not come", async () => {
    const shape: Shape = { box: [1, 1, 1], parts: [{ mat: "bois", positions: new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0, 1, 0]), indices: new Uint16Array([0, 1, 2]) }, { mat: "bois", tint: ["#ff0000", 0, 1], positions: new Float32Array(9), indices: new Uint16Array([0, 1, 2]) }] };
    const ready = vi.fn(), load = vi.fn(async () => shape), t = createThings(THREE, { ready, shapeOf: (l) => (l.de === "piano" ? { key: "piano", tints: { bois: ["#00ff00", 0, 1] }, load } : l.de === "perdu" ? { key: "perdu", load: () => Promise.reject(new Error("404")) } : null) });
    const a = t.object(thing, { de: "piano" }), b = t.object({ ...thing, id: "p" }, { de: "piano" }), lost = t.object({ ...thing, id: "q" }, { de: "perdu", teintes: { bois: "#0000ff" } });
    const gone = t.object({ ...thing, id: "r" }, { de: "piano" });
    t.forget("r");
    await vi.waitFor(() => expect(ready).toHaveBeenCalledTimes(2)); // once a look, whatever the number of items
    expect(meshes(a)[0]!.geometry).toBe(meshes(b)[0]!.geometry);
    expect((meshes(a)[0]!.material as THREE.MeshStandardMaterial).color.getHexString()).toBe("00ff00");
    expect(size(a).slice(3, 5)).toEqual([1, 1]);
    expect((meshes(lost)[0]!.material as THREE.MeshStandardMaterial).color.getHexString()).toBe("0000ff");
    expect(meshes(gone)).toEqual([]);
    t.dispose();
  });
});

describe("createStage, with the real three.js", () => {
  const made = (place: Place, dress?: Dress, options = {}) => { const s = createStage(THREE, options); s.build(place, dress); return s; };

  it("draws a floor with its thickness, round when it is, and an L as an L", () => {
    expect(size(groups(made(stage()).group, "floor")[0]!)).toEqual([0, -0.3, 0, 8, 0, 4]);
    const over = (s: ReturnType<typeof made>, x: number, z: number) => { s.group.updateMatrixWorld(true); return new THREE.Raycaster(new THREE.Vector3(x, 5, z), new THREE.Vector3(0, -1, 0)).intersectObjects(groups(s.group, "floor")).length > 0; };
    const round = made(stage(), { ronde: true });
    expect([over(round, 4, 2), over(round, 0.1, 0.1)]).toEqual([true, false]);
    const L = made(stage({ walls: [], rooms: [{ id: "l", nom: "", x: 0, y: 0, w: 4, h: 4, forme: [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]] }] }));
    expect([over(L, 1, 3), over(L, 3, 3)]).toEqual([true, false]);
  });

  it("leaves a door ajar in its frame, a window framed, and nothing in a plain opening", () => {
    const opening = (id: string, kind: string, pos: number) => ({ id, wallId: "fond", pos, largeur: 1, kind });
    const s = made(stage({ doors: [opening("d", "porte", 0.25), opening("o", "ouverture", 0.75)], windows: [{ id: "f", wallId: "fond", pos: 0.5, largeur: 1 }] })), [door] = groups(s.group, "door");
    expect([groups(s.group, "door").length, groups(s.group, "window").length, s.marks.children.length]).toEqual([1, 1, 0]);
    const leaf = size(door!.children.at(-1)!);
    expect(leaf[5]! - leaf[2]!).toBeGreaterThan(0.8); // it stands across the wall, not along it
  });

  it("marks a way in on a floor without walls, at the edge or where it is set back", () => {
    const place = stage({ doors: [{ id: "j", roomId: "plateau", mur: "w", pos: 0.5, largeur: 0.9, kind: "porte" }], windows: [{ id: "f", roomId: "plateau", mur: "e", pos: 0.5, largeur: 0.9 }] });
    const at = (d?: Dress) => made(place, d).marks.children.map((m: THREE.Object3D) => [m.position.x, m.position.z]);
    expect(at()).toEqual([[0, 2]]);
    expect(at({ points: { j: { x: 1, y: 1.5 } } })).toEqual([[1, 1.5]]);
  });

  it("does not draw the sides the audience looks from", () => {
    const room = (sides: string[] | null) => made(stage({ walls: [], public: sides, rooms: [{ id: "r", nom: "", x: 0, y: 0, w: 6, h: 4 }] }));
    expect(groups(room(null).group, "wall")).toHaveLength(4);
    expect(groups(room(["s", "w"]).group, "wall")).toHaveLength(2);
    expect(groups(room(["n", "e", "s", "w"]).group, "wall")).toHaveLength(0);
  });

  it("dresses the walls indoors only, and a bare stage with curtains", () => {
    const count = (s: ReturnType<typeof made>) => meshes(s.group).length;
    expect(count(made(stage(), { nu: true }))).toBeGreaterThan(count(made(stage(), { dehors: true })));
    expect(count(made(stage({ walls: [] })))).toBe(count(made(stage({ walls: [] }), { nu: true })) + 5);
  });

  it("moves the items without building the place again, as a shape or as a plain box", () => {
    const s = made(home), wall = groups(s.group, "wall")[0], items = [...home.items, { id: "x", nom: "?", categorie: "fusée", x: 1, y: 2, w: 1, d: 1, h: 0, angle: 0 }];
    s.items(items);
    const [sofa, box] = groups(s.group, "item");
    expect([sofa!.userData.itemId, sofa!.position.toArray(), box!.scale.y]).toEqual(["s", [2, 0, 1], 0.01]);
    expect(size(sofa!)[3]! - size(sofa!)[0]!).toBeLessThan(1); // turned a quarter
    s.items([{ ...items[0]!, x: 3, z: 1 }]);
    expect([groups(s.group, "item").length, sofa!.position.toArray(), groups(s.group, "wall")[0] === wall]).toEqual([1, [3, 1, 1], true]);
    s.items([{ ...items[1]!, id: "s" }]); // no look any more: a box
    expect(groups(s.group, "item")[0]).not.toBe(sofa);
    s.items([]);
    expect(groups(s.group, "item")).toEqual([]);
  });

  it("looks into a room: what stands before the eye is not drawn, but still shades when the sun is out", () => {
    const s = made(home), shown = () => groups(s.group, "wall").filter((g) => g.visible).length, roofs = () => groups(s.group, "ceiling").filter((g) => g.visible).length;
    s.facing({ x: 20, z: 1.5 }); // from the east
    expect([shown(), roofs()]).toEqual([6, 0]);
    const door = groups(s.group, "door")[0]!;
    expect(door.visible).toBe(true); // its wall is hidden, the other room's is not
    s.facing({ x: 20, z: 1.5 }, true);
    expect([shown(), roofs()]).toEqual([8, 2]);
    expect(groups(s.group, "wall").filter((g) => (meshes(g)[0]!.material as THREE.Material).colorWrite)).toHaveLength(6);
    s.facing(null);
    expect([shown(), meshes(groups(s.group, "wall")[0]!).every((m) => (m.material as THREE.Material).colorWrite)]).toEqual([8, true]);
  });

  it("follows the light, each floor with its own", () => {
    const s = made(home, {}, { floorOf: (f: { usage: string }) => (f.usage === "sdb" ? { sol: "carrelage" } : null), small: true });
    const top = (i: number) => ((groups(s.group, "floor")[i] as THREE.Mesh).material as THREE.MeshStandardMaterial[])[0]!;
    expect(s.colours(LIGHTS.soir).wall).toBe(LIGHTS.soir.wall);
    expect([`#${top(0).color.getHexString()}`, `#${top(1).color.getHexString()}`]).toEqual([LIGHTS.soir.floor, blend(FLOORS.carrelage!, LIGHTS.soir.floor, 0.22)]);
    s.build({ ...home, rooms: home.rooms.map((r) => ({ ...r, usage: "salon" })) }); // the same material for the same floor
    expect(top(0)).toBe(top(1));
    s.items(home.items);
    s.dispose();
    expect(groups(s.group, "wall")).toEqual([]);
  });
});

describe("an item under a finger", () => {
  const down = (x: number, z: number) => new THREE.Raycaster(new THREE.Vector3(x, 9, z), new THREE.Vector3(0, -1, 0));
  const glows = (s: ReturnType<typeof createStage>, i: number) => meshes(groups(s.group, "item")[i]!).every((m) => (m.material as THREE.MeshStandardMaterial).emissiveIntensity === 0.45);
  const chairs = Array.from({ length: 300 }, (_, i) => ({ id: `c${i}`, nom: "", categorie: "chair", x: 0.5 + (i % 20) * 0.6, y: 0.5 + Math.floor(i / 20) * 0.6, w: 0.45, d: 0.45, h: 0.9, angle: 0 }));

  it("names it, and nothing where there is a wall, a floor or a void", () => {
    const s = createStage(THREE);
    s.build(home); s.items([...home.items, { id: "x", nom: "", categorie: "fusée", x: 5.5, y: 1, w: 1, d: 1, h: 1, angle: 0 }]);
    expect([s.at(down(2, 1)), s.at(down(5.5, 1)), s.at(down(1, 2.6)), s.at(down(4, 0.3)), s.at(down(50, 50))]).toEqual(["s", "x", null, null, null]);
    // From the east, through the wall that is not drawn.
    const east = new THREE.Raycaster(new THREE.Vector3(20, 0.5, 1), new THREE.Vector3(-1, 0, 0));
    expect(s.at(east)).toBeNull();
    s.facing({ x: 20, z: 1 }, true);
    expect(s.at(east)).toBe("x");
  });

  it("opens and closes a door by its id, until the place is built again", () => {
    const s = createStage(THREE), id = home.doors[0]!.id;
    const leaf = () => groups(s.group, "door")[0]!.children.find((c) => c instanceof THREE.Group)!.rotation.y;
    s.build(home);
    expect([leaf(), s.door(id, 0), leaf()]).toEqual([1.3, true, 0]);
    s.items([]);
    expect([s.door(id, 90), s.door(id, NaN), s.door("nowhere", 0)]).toEqual([true, false, false]);
    expect(leaf()).toBeCloseTo(Math.PI / 2);
    expect([s.door(id, -20), leaf()]).toEqual([true, 0]);
    s.build(home);
    expect(leaf()).toBe(1.3);
  });

  it("shares what three hundred chairs are drawn with, and puts one forward alone", () => {
    const s = createStage(THREE);
    s.build(home); s.items(chairs);
    expect(new Set(meshes(s.group, "item").map((m) => m.geometry)).size).toBe(2);
    s.highlight("c7");
    expect([glows(s, 6), glows(s, 7), glows(s, 8)]).toEqual([false, true, false]);
    s.items(chairs.map((c) => ({ ...c, x: c.x + 0.1 })));
    expect(glows(s, 7)).toBe(true);
    s.items(chairs.slice(0, 3)); s.highlight(null);
    expect(new Set(meshes(s.group, "item").map((m) => m.material)).size).toBe(2);
  });
});

describe("createLighting", () => {
  it("lights from the set's lamps, and keeps the sky up wherever its group goes", () => {
    const L = createLighting(THREE, { small: true }), at = { w: 8, d: 6, x: 4, z: 3 };
    L.group.position.set(-4, 0, -6);
    L.group.updateMatrixWorld(true);
    expect(new THREE.Vector3().setFromMatrixPosition(L.hemi.matrixWorld).normalize().y).toBeCloseTo(1, 4);
    expect(L.reach(at)).toBe(7);
    L.light(LIGHTS.soir, at, [{ id: "l", nom: "", categorie: "lampadaire", x: 1, y: 2, w: 0.4, d: 0.4, h: 1.6, angle: 0 }], "#123456");
    expect(L.bulbs.map((b) => b.intensity)).toEqual([16, 0]);
    expect(L.sun.castShadow).toBe(true);
    const sky = L.light({ ...LIGHTS.noir, lampe: undefined, from: [0, 5, 4] }, at, [], "#123456");
    expect([L.sun.castShadow, L.bulbs[0]!.intensity, sky instanceof THREE.CanvasTexture]).toEqual([false, 0, true]);
    L.dispose();
  });
});

describe("a dressed view", () => {
  const renderer = { domElement: canvas(), shadowMap: {} as { type?: number }, toneMapping: 0, setPixelRatio() {}, setSize() {}, render: vi.fn(), dispose: vi.fn() };
  const view = (dressed: Parameters<typeof createView>[2]) => createView(THREE, { clientWidth: 800, clientHeight: 400, appendChild() {} } as unknown as HTMLElement, { renderer, ...dressed });
  const scene = () => renderer.render.mock.calls.at(-1)![0] as THREE.Scene;
  beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }));

  it("draws a home by its hour, and its items where they are moved", () => {
    const v = view({ dressed: true });
    v.move([]); // nothing drawn yet
    v.update(home, { sun: { on: true, dir: [0, 0.5, 1] }, extra: (g) => g.add(new THREE.Object3D()) });
    expect((scene().background as THREE.Color).getHexString()).toBe("e8f0ff");
    expect(groups(scene(), "ceiling").every((g) => g.visible)).toBe(true);
    v.update(home, { sun: { on: false, dir: [0, -1, 0] } });
    expect((scene().background as THREE.Color).getHexString()).toBe("0d1117");
    v.update(home, { dark: true });
    expect((scene().background as THREE.Color).getHexString()).toBe("1b2333");
    v.move([{ ...home.items[0]!, x: 1 }]);
    expect(groups(scene(), "item")[0]!.position.x).toBe(1);
    v.dispose();
  });

  it.each([[true], [false]])("says what item is at a point of the page (dressed: %s)", (dressed) => {
    const v = view({ dressed });
    expect(v.itemAt(0, 0)).toBeNull();
    const place = { ...home, rooms: [], windows: [], doors: [], items: [{ ...home.items[0]!, x: 0, y: 0 }] };
    v.update(place);
    v.highlight("s");
    expect([v.itemAt(410, 200), v.itemAt(15, 25)]).toEqual(["s", null]);
  });

  it("opens a door of a dressed view, and draws it; a plain view has none", () => {
    const v = view({ dressed: true }), id = home.doors[0]!.id;
    v.update(home);
    const before = renderer.render.mock.calls.length;
    expect([v.door(id, 90), renderer.render.mock.calls.length - before, v.door("nowhere", 90)]).toEqual([true, 1, false]);
    v.dispose();
    const plain = view({});
    plain.update(home);
    expect(plain.door(id, 90)).toBe(false);
  });

  it("draws a stage in the light given", () => {
    const v = view({ dressed: { small: true } });
    v.update(stage(), { light: LIGHTS.soir, dress: { sol: "noir" } });
    expect(scene().background).toBeInstanceOf(THREE.CanvasTexture);
    v.dispose();
  });

  it("moves the items of a plain view too, and takes away the one that left", () => {
    const v = view({});
    v.update({ ...home, items: [...home.items, { ...home.items[0]!, id: "z" }] });
    v.move([{ ...home.items[0]!, x: 1 }]);
    const items = groups(scene(), "item") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
    expect(items.map((m) => [m.userData.itemId, m.position.x])).toEqual([["s", 1]]);
    v.highlight("s");
    expect(items[0]!.material.emissive.getHex()).toBe(0x73501f);
    v.highlight(null);
    expect(items[0]!.material.emissive.getHex()).toBe(0);
  });
});
