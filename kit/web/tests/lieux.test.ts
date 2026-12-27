import { describe, expect, it } from "vitest";
import {
  buildModel, CEILING, FORMAT, fromMaison, isPolygon, LINTEL, openingCenter, outline, placeBounds, PlaceError, readPlace, SILL, toMaison,
  wallBoxes, wallOf, walls, type Box, type Place, type Pt,
} from "../src/client/lieux.js";
import { area, bbox, centroid, contains, isSimple, segmentsMeet, signedArea, toSegment } from "../src/client/lieux-polygon.js";
import { solarNoon, sunAt, sunDirection, utcOffset } from "../src/client/lieux-sun.js";

const place = (p: Partial<Place> = {}): Place => ({ format: FORMAT, id: "p", nom: "Essai", rooms: [], walls: [], windows: [], doors: [], items: [], ...p });
const room = (id: string, x: number, y: number, w: number, h: number, more = {}) => ({ id, nom: id, usage: "salon", x, y, w, h, ...more });
/** An L: a 4 × 4 room without its bottom right quarter. */
const L_SHAPE: Pt[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
const ell = (id = "l") => room(id, 0, 0, 4, 4, { forme: L_SHAPE });
const sofa = { id: "c", roomId: "a", nom: "Canapé", categorie: "sofa", x: 1, y: 1, w: 2, d: 0.9, h: 0.8, angle: 90 };
const r2 = (v: number) => Math.round(v * 100) / 100;
const kinds = (boxes: Box[]) => boxes.map((b) => b.kind);

describe("readPlace", () => {
  it("reads a whole place, keeps every field it does not know, and leaves the document alone", () => {
    const doc = {
      format: FORMAT, id: "s", nom: "Scène", hauteur: 6, nord: 10, public: ["s"], gradins: { rangs: 4 }, ext: { theatre: { forme: "frontale" } },
      rooms: [room("a", 0, 0, 8, 6, { murs: false, hauteur: null, couleur: "noir" })],
      walls: [{ id: "f", a: [2, 1], b: [4, 1], hauteur: 2.4, epaisseur: 0.05, toile: true }],
      doors: [{ id: "d", wallId: "f", kind: "porte", pos: 0.5, largeur: 0.8, nom: "Fond" }],
      items: [{ ...sofa, categorie: "trône", z: 0.4, matiere: "bois" }],
    };
    const before = structuredClone(doc);
    const read = readPlace(doc);
    expect(read).toEqual({ ...doc, windows: [] });
    expect(doc).toEqual(before);
    expect(readPlace(JSON.parse(JSON.stringify(read)))).toEqual(read);
    expect(buildModel(read).items[0]).toMatchObject({ categorie: "trône", sx: 2, sy: 0.8, sz: 0.9 }); // unknown: a plain box
  });

  it("refuses another version, saying so", () => {
    for (const format of ["lieux/v2", "espaces/v1", undefined]) {
      try { readPlace({ ...place(), format }); expect.unreachable(); } catch (e) {
        expect(e).toBeInstanceOf(PlaceError);
        expect((e as PlaceError).code).toBe("version");
      }
    }
  });

  const a = room("a", 0, 0, 4, 3);
  const win = { id: "w", roomId: "a", mur: "n", pos: 0.5, largeur: 1 };
  it.each<[string, unknown, RegExp]>([
    ["not an object", [], /not an object/],
    ["no id", { ...place(), id: "" }, /place\.id/],
    ["no name", { ...place(), nom: 3 }, /place\.nom/],
    ["a null height", { ...place(), hauteur: 0 }, /place\.hauteur/],
    ["an unknown side", { ...place(), public: ["tour"] }, /place\.public/],
    ["ext a list", { ...place(), ext: [] }, /place\.ext/],
    ["rooms an object", { ...place(), rooms: {} }, /place\.rooms: not a list/],
    ["a room that is a text", { ...place(), rooms: ["a"] }, /rooms\[0\]: not an object/],
    ["an id twice", { ...place(), rooms: [a, a] }, /taken twice/],
    ["a room with no width", { ...place(), rooms: [{ ...a, w: 0 }] }, /rooms\[0\]\.w/],
    ["a NaN", { ...place(), rooms: [{ ...a, x: Number.NaN }] }, /rooms\[0\]\.x/],
    ["a usage that is a number", { ...place(), rooms: [{ ...a, usage: 1 }] }, /usage/],
    ["murs a text", { ...place(), rooms: [{ ...a, murs: "non" }] }, /murs/],
    ["an outline of two points", { ...place(), rooms: [{ ...a, forme: [[0, 0], [1, 1]] }] }, /3 to 200/],
    ["an outline of texts", { ...place(), rooms: [{ ...a, forme: ["a", "b", "c"] }] }, /list of \[x, y\]/],
    ["an outline that crosses itself", { ...place(), rooms: [{ ...a, forme: [[0, 0], [4, 3], [4, 0], [0, 3]] }] }, /crosses/],
    ["a box that is not the outline's", { ...place(), rooms: [{ ...ell(), w: 9 }] }, /box of its outline/],
    ["a wall with no length", { ...place(), walls: [{ id: "f", a: [1, 1], b: [1, 1], hauteur: 2 }] }, /no length/],
    ["a wall from nowhere", { ...place(), walls: [{ id: "f", a: null, b: [1, 1], hauteur: 2 }] }, /a and b/],
    ["a window on no room", { ...place(), rooms: [a], windows: [{ ...win, roomId: "z" }] }, /one room or one free wall/],
    ["a window on nothing", { ...place(), windows: [{ ...win, roomId: undefined }] }, /one room or one free wall/],
    ["a window on a room and a wall", { ...place(), rooms: [a], walls: [{ id: "f", a: [0, 0], b: [1, 1], hauteur: 2 }], windows: [{ ...win, wallId: "f" }] }, /one room or one free wall/],
    ["a window on no side", { ...place(), rooms: [a], windows: [{ ...win, mur: "x" }] }, /mur/],
    ["an edge past the last", { ...place(), rooms: [ell("a")], windows: [{ ...win, arete: 6 }] }, /edge/],
    ["a window past its wall", { ...place(), rooms: [a], windows: [{ ...win, pos: 1.2 }] }, /pos/],
    ["a window upside down", { ...place(), rooms: [a], windows: [{ ...win, bas: 1.5, haut: 1 }] }, /its top/],
    ["a door that is a window", { ...place(), rooms: [a], doors: [{ ...win, kind: "fenetre" }] }, /kind/],
    ["an item in no room", { ...place(), items: [sofa] }, /roomId/],
    ["an item with no depth", { ...place(), rooms: [a], items: [{ ...sofa, d: 0 }] }, /items\[0\]\.d/],
    ["an item without a category", { ...place(), rooms: [a], items: [{ ...sofa, categorie: null }] }, /categorie/],
  ])("refuses %s", (_, doc, why) => {
    expect(() => readPlace(doc)).toThrow(why);
  });
});

describe("a room's walls", () => {
  it("runs a rectangle's left to right and top to bottom, a polygon's along its outline", () => {
    const r = room("a", 1, 1, 4, 3);
    expect(outline(r)).toEqual([[1, 1], [5, 1], [5, 4], [1, 4]]);
    expect(walls(r).map((w) => [w.mur, w.a, w.b, w.normal])).toEqual([["n", [1, 1], [5, 1], 0], ["e", [5, 1], [5, 4], 90], ["s", [1, 4], [5, 4], 180], ["w", [1, 1], [1, 4], 270]]);
    expect(isPolygon(r)).toBe(false);
    expect(walls(ell()).map((w) => w.mur)).toEqual(["n", "e", "s", "e", "s", "w"]);
    // drawn the other way round, the same walls look the same way
    expect(walls(room("l", 0, 0, 4, 4, { forme: [...L_SHAPE].reverse() })).map((w) => w.mur).sort()).toEqual(["e", "e", "n", "s", "s", "w"]);
    expect(openingCenter(r, { mur: "s", pos: 0.25 })).toEqual({ x: 2, y: 4 });
    expect(openingCenter(ell(), { arete: 3, pos: 0.5 })).toEqual({ x: 2, y: 3 });
    expect(wallOf(ell(), {}).i).toBe(0);
    expect(wallOf(r, {}).mur).toBe("e");
  });
});

describe("the 3D model", () => {
  const a = room("a", 0, 0, 4, 3), b = room("b", 4, 0, 3, 3);

  it("cuts a wall around a window as Maison does: full wall, sill, lintel, glass, full wall", () => {
    const m = buildModel(place({ rooms: [a], windows: [{ id: "w", roomId: "a", mur: "n", pos: 0.5, largeur: 1.2 }] }));
    const north = m.boxes.filter((o) => o.mur === "n");
    expect(north.map((o) => [o.kind, r2(o.x), r2(o.sx), r2(o.y), r2(o.sy)])).toEqual([
      ["wall", 0.7, 1.4, 1.25, 2.5], ["wall", 2, 1.2, r2(SILL / 2), SILL], ["wall", 2, 1.2, r2((LINTEL + 2.5) / 2), r2(2.5 - LINTEL)],
      ["glass", 2, 1.2, r2((SILL + LINTEL) / 2), r2(LINTEL - SILL)], ["wall", 3.3, 1.4, 1.25, 2.5],
    ]);
    expect(m.boxes).toHaveLength(5 + 3);
    expect(m.floors).toEqual([{ roomId: "a", usage: "salon", x: 2, z: 1.5, sx: 4, sz: 3, points: null, height: CEILING, walled: true }]);
    expect([m.center, m.size]).toEqual([{ x: 2, z: 1.5 }, 4]);
  });

  it("opens a door from the floor, with its leaf; an opening has none", () => {
    const door = { id: "d", roomId: "a", mur: "e" as const, pos: 0.5, largeur: 0.9 };
    const of = (kind: "porte" | "ouverture") => buildModel(place({ rooms: [a], doors: [{ ...door, kind }] })).boxes.filter((o) => o.mur === "e");
    expect(kinds(of("porte"))).toEqual(["wall", "wall", "door", "wall"]);
    expect(of("porte")[2]).toMatchObject({ x: 4, z: 1.5, y: LINTEL / 2, sy: LINTEL, sz: expect.closeTo(0.9, 9) });
    expect(kinds(of("ouverture"))).toEqual(["wall", "wall", "wall"]);
  });

  it("opens the wall of the room behind too, once, and no wall that is elsewhere", () => {
    const door = { id: "d", roomId: "a", mur: "e" as const, pos: 0.5, largeur: 0.9, kind: "porte" as const };
    const m = buildModel(place({ rooms: [a, b, room("c", 12, 0, 3, 3)], doors: [door] }));
    expect(m.boxes.filter((o) => o.kind === "door")).toHaveLength(1);
    expect(kinds(m.boxes.filter((o) => o.roomId === "b" && o.mur === "w"))).toEqual(["wall", "wall", "wall"]);
    expect(m.boxes.filter((o) => o.roomId === "c")).toHaveLength(4);
    expect(m.boxes.filter((o) => o.roomId === "b" && o.mur !== "w")).toHaveLength(3);
    // a room beside on the same line, not behind: untouched
    const beside = buildModel(place({ rooms: [a, room("e", 4, 3, 3, 3)], doors: [door] }));
    expect(beside.boxes.filter((o) => o.roomId === "e")).toHaveLength(4);
  });

  it("makes one hole of two that overlap, clips one wider than its wall, stacks one over another", () => {
    const wall = { a: [0, 0] as Pt, b: [4, 0] as Pt };
    const full = (boxes: Box[]) => boxes.filter((o) => o.sy === 2.5).reduce((s, o) => s + o.sx, 0);
    const over = wallBoxes(wall, [{ from: 1, to: 2.2, bas: 0.9, haut: 2.1, fill: "glass" }, { from: 1.4, to: 2.6, bas: 0.9, haut: 2.1, fill: "glass" }], 2.5);
    expect(over.every((o) => o.sx > 0)).toBe(true);
    expect(full(over)).toBeCloseTo(4 - 1.6, 9);
    expect(over.filter((o) => o.kind === "glass").reduce((s, o) => s + o.sx, 0)).toBeCloseTo(1.6, 9);
    expect(kinds(wallBoxes(wall, [{ from: -3, to: 9, bas: 0.9, haut: 2.1, fill: "glass" }], 2.5))).toEqual(["wall", "wall", "glass"]);
    const stacked = wallBoxes(wall, [{ from: 1, to: 2, bas: 1.8, haut: 2.2, fill: "glass" }, { from: 1, to: 2, bas: 0, haut: 1.5, fill: "door" }], 2.5);
    expect(stacked.map((o) => [o.kind, r2(o.sy)])).toEqual([["wall", 2.5], ["wall", 0.3], ["wall", 0.3], ["door", 1.5], ["glass", 0.4], ["wall", 2.5]]);
    expect(wallBoxes(wall, [{ from: 5, to: 6, bas: 0, haut: 2, fill: null }], 2.5)).toHaveLength(1);
  });

  it("gives an L its outline and a slanted edge its angle", () => {
    expect(buildModel(place({ rooms: [ell()] })).floors[0]!.points).toEqual(L_SHAPE);
    const cut = room("p", 0, 0, 4, 4, { forme: [[0, 0], [4, 0], [4, 2], [2, 4], [0, 4]] });
    const m = buildModel(place({ rooms: [cut], windows: [{ id: "g", roomId: "p", mur: "s", arete: 2, pos: 0.5, largeur: 1 }] }));
    const slanted = m.boxes.filter((o) => o.arete === 2);
    expect(kinds(slanted)).toEqual(["wall", "wall", "wall", "glass", "wall"]);
    for (const o of slanted) expect(o.ry).toBeCloseTo(-Math.atan2(2, -2), 9);
  });

  it("draws a stage: no wall of its own, free walls at their height, a way in on its edge that cuts nothing", () => {
    const m = buildModel(place({
      hauteur: 6, public: ["s"], rooms: [room("a", 0, 0, 8, 6, { murs: false })],
      walls: [{ id: "f", a: [2, 1], b: [4, 1], hauteur: 2.4, epaisseur: 0.05 }, { id: "g", a: [6, 1], b: [6, 3], hauteur: 3 }],
      doors: [{ id: "d", wallId: "f", kind: "porte", pos: 0.5, largeur: 0.8 }, { id: "e", roomId: "a", mur: "w", kind: "ouverture", pos: 0.5, largeur: 1 }],
    }));
    expect(kinds(m.boxes)).toEqual(["wall", "wall", "door", "wall", "wall"]);
    expect(m.boxes[0]).toMatchObject({ wallId: "f", roomId: null, sy: 2.4, sz: 0.05 });
    expect(m.boxes[4]).toMatchObject({ wallId: "g", sy: 3, sx: 0.1, sz: 2 });
    expect(m.floors[0]).toMatchObject({ walled: false, height: 6 });
  });

  it("sets a room's own height before the place's, and an item at its size, its height and its angle", () => {
    const m = buildModel(place({ hauteur: 2.7, rooms: [room("a", 0, 0, 4, 3, { hauteur: 3 }), b], items: [{ ...sofa, z: 0.5 }, { ...sofa, id: "t", h: 0, angle: 0 }] }));
    expect(m.boxes.filter((o) => o.roomId === "a").every((o) => o.sy === 3)).toBe(true);
    expect(m.boxes.filter((o) => o.roomId === "b").every((o) => o.sy === 2.7)).toBe(true);
    expect(m.items[0]).toEqual({ itemId: "c", categorie: "sofa", nom: "Canapé", x: 1, y: 0.9, z: 1, sx: 2, sy: 0.8, sz: 0.9, ry: -Math.PI / 2 });
    expect(m.items[1]).toMatchObject({ sy: 0.02, ry: 0 });
  });

  it("frames what the place holds, and something when it is empty", () => {
    expect(placeBounds(place())).toBeNull();
    expect(buildModel(place()).size).toBe(8);
    expect(placeBounds(place({ walls: [{ id: "f", a: [-1, 0], b: [2, 5], hauteur: 2 }] }))).toEqual({ x0: -1, y0: 0, x1: 2, y1: 5 });
  });
});

describe("Maison, there and back", () => {
  const plan = {
    rooms: [room("a", 0, 0, 4, 3, { forme: null }), { ...ell("l"), nom: "Séjour" }],
    windows: [{ id: "w", roomId: "a", mur: "n", pos: 0.3, largeur: 1.6, arete: null, obstacles: { balcon: { profondeur: 1 } } }],
    doors: [{ id: "d", roomId: "l", mur: "e", arete: 3, pos: 0.4, largeur: 0.8, kind: "porte" }],
    furniture: [sofa],
    zones: [{ id: "z", roomId: "a", nom: "Rebord", x: 1, y: 1 }], devices: [],
  };
  const home = { hauteur: 2.6, nord: 15, latitude: 48.85, longitude: 2.35 };

  it("gives back the same rooms, windows (but for their obstacles), doors and furniture", () => {
    const p = fromMaison(plan, home, { id: "h", nom: "Chez moi" });
    expect(readPlace(JSON.parse(JSON.stringify(p)))).toEqual(p);
    expect(JSON.stringify(p)).not.toMatch(/obstacles|Rebord|longitude/);
    const back = toMaison(p);
    expect(back.lost).toEqual([]);
    const { obstacles: _, ...bare } = plan.windows[0]!;
    expect(back.plan).toEqual({ rooms: plan.rooms, windows: [bare], doors: plan.doors, furniture: plan.furniture });
    expect(back.home).toEqual({ hauteur: 2.6, nord: 15, latitude: 48.85 });
  });

  it("takes a plan with neither doors, furniture nor height", () => {
    const p = fromMaison({ rooms: [], windows: [] }, { hauteur: null }, { id: "h", nom: "" });
    expect(p).toEqual({ ...place(), id: "h", nom: "", hauteur: CEILING });
  });

  it("names what Maison cannot hold", () => {
    const ring = Array.from({ length: 41 }, (_, i): Pt => [Math.cos((i * 2 * Math.PI) / 41), Math.sin((i * 2 * Math.PI) / 41)]);
    const p = readPlace(place({
      public: ["s"], rooms: [room("a", 0, 0, 4, 3, { hauteur: 3, usage: "loge" }), { id: "b", nom: "b", x: 0, y: 0, w: 1, h: 1, murs: true }, { ...room("o", 0, 0, 1, 1), ...bbox(ring), forme: ring }],
      walls: [{ id: "f", a: [0, 0], b: [1, 1], hauteur: 2 }],
      windows: [{ id: "w", roomId: "o", mur: "n", pos: 0.5, largeur: 0.1 }],
      doors: [{ id: "d", wallId: "f", kind: "porte", pos: 0.5, largeur: 0.8 }, { id: "e", roomId: "a", mur: "n", kind: "porte", pos: 0.5, largeur: 0.8, nom: "Cour", bas: null }],
      items: [{ ...sofa, z: 0.4 }, { ...sofa, id: "t", z: 0 }, { ...sofa, id: "u", roomId: null }],
    }));
    const { plan: back, lost } = toMaison(p);
    expect(lost.map((l) => [l.list, l.id, l.field].join(" "))).toEqual([
      "place p public", "rooms a hauteur", "rooms a usage", "rooms o ", "walls f ", "windows w ", "doors d ", "doors e nom", "items c z", "items u ",
    ]);
    expect(back.rooms.map((r) => [r.id, r.usage])).toEqual([["a", "autre"], ["b", "autre"]]);
    expect(back.doors).toEqual([{ id: "e", roomId: "a", mur: "n", pos: 0.5, largeur: 0.8, kind: "porte" }]);
    expect(back.furniture.map((f) => f.id)).toEqual(["c", "t"]);
  });
});

describe("the polygons and the sun", () => {
  it("measures an outline", () => {
    expect([area(L_SHAPE), signedArea([...L_SHAPE].reverse())]).toEqual([12, -12]);
    const c = centroid(L_SHAPE);
    expect([r2(c.x), r2(c.y)]).toEqual([1.67, 1.67]);
    expect(centroid([[0, 0], [2, 0]])).toEqual({ x: 1, y: 0 });
    expect([contains(L_SHAPE, 1, 3), contains(L_SHAPE, 3, 3), contains(L_SHAPE, 2, 3)]).toEqual([true, false, true]);
    expect(toSegment(1, 1, [0, 0], [0, 0])).toEqual({ d: Math.SQRT2, t: 0 });
    expect(segmentsMeet([0, 0], [2, 2], [0, 2], [2, 0])).toBe(true);
    expect(segmentsMeet([0, 0], [1, 0], [0, 1], [1, 1])).toBe(false);
    expect([isSimple(L_SHAPE), isSimple([[0, 0], [1, 1]]), isSimple([[0, 0], [0, 0], [1, 1]]), isSimple([[0, 0], [4, 0], [2, 0]])]).toEqual([true, false, false, false]);
  });

  it("places the sun by the clock and the plan's north", () => {
    const paris = { latitude: 48.85, nord: 0 };
    const noon = sunDirection(paris, 6, 13);
    expect([noon.on, r2(noon.dir[0]), noon.dir[2] > 0]).toEqual([true, 0, true]); // the south, down the plan
    expect(Math.hypot(...noon.dir)).toBeCloseTo(1, 9);
    expect(sunDirection({ ...paris, nord: 90 }, 6, 13).dir[0]).toBeGreaterThan(0.3);
    expect(sunDirection(paris, 12, 5).on).toBe(false);
    expect([utcOffset("Europe/Paris", 17), utcOffset("Europe/Paris", 198)]).toEqual([1, 2]);
    expect(solarNoon(1)).toBe(13);
    expect(solarNoon(7, { longitude: 2.35 })).toBeCloseTo(13.94, 1);
    expect(() => sunAt(48, 13, 12)).toThrow(RangeError);
  });
});
