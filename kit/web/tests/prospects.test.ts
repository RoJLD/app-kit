// Companies to offer something to (src/prospects), over a directory made of invented companies: no network.
import { describe, expect, it } from "vitest";
import { createDirectory, distanceKm, findCompanies, objects, type Area, type DirectoryRecord, type Profile } from "../src/prospects/index.js";

const HERE: Area = { name: "Ici", departments: ["69"], lat: 45, lon: 5, radiusKm: 10 };
const REPAIR: Profile = { id: "repair", naf: ["33.12Z"], points: 50, reason: "elle répare" };
const place = (o: DirectoryRecord = {}) => ({ etat_administratif: "A", statut_diffusion_etablissement: "O", activite_principale: "33.12Z", latitude: "45.01", longitude: "5", code_postal: "69001", libelle_commune: "ICI", adresse: "1 RUE X", tranche_effectif_salarie: "11", ...o });
const company = (siren: string, o: DirectoryRecord = {}, at: DirectoryRecord = {}): DirectoryRecord => ({
  siren, nom_raison_sociale: `E${siren}`, etat_administratif: "A", statut_diffusion: "O", opposition_diffusion_commerciale: false, nature_juridique: "5710",
  complements: {}, categorie_entreprise: "PME", siege: { departement: "69" }, dirigeants: [{ type_dirigeant: "personne physique", nom: "SECRET" }], matching_etablissements: [place(at)], ...o,
});
const over = (results: DirectoryRecord[], pages = 1) => ({ page: async () => ({ results, total_pages: pages }) });
const find = (results: DirectoryRecord[], profile: Partial<Profile> = {}, area = HERE) => findCompanies({ areas: [area], profiles: [{ ...REPAIR, ...profile }] }, { directory: over(results) });
const sirens = (got: { companies: { siren: string }[] }) => got.companies.map((c) => c.siren);

describe("who is left out", () => {
  it("leaves out objections, sole traders, closed companies, other trades and what is too far", async () => {
    const got = await find([
      company("1"), company("2", { opposition_diffusion_commerciale: true }), company("3", { statut_diffusion: "P" }), company("4", { nature_juridique: "1000" }),
      company("5", { etat_administratif: "C" }), company("6", {}, { latitude: "46" }), company("7", {}, { activite_principale: "56.10A" }), company("8", {}, { etat_administratif: "F" }),
    ]);
    expect(sirens(got)).toEqual(["1"]);
    expect(got.left).toEqual({ objecting: ["2", "3"], soleTraders: 1, offTopic: 0 });
  });
  it("keeps no person's name", async () => {
    expect(JSON.stringify(await find([company("1")]))).not.toContain("SECRET");
  });
  it("says when the register does not answer on canvassing", async () => {
    expect((await find([company("1", { opposition_diffusion_commerciale: null }), company("2")])).companies.map((c) => [c.siren, c.consent])).toEqual([["1", null], ["2", true]]);
    expect([objects({ statut_diffusion: "P" }), objects({ opposition_diffusion_commerciale: false }), objects({})]).toEqual([true, false, null]);
  });
  it("never brings back a company that refused, keeps the best of each profile, and a company once", async () => {
    const results = [company("1", {}, { tranche_effectif_salarie: "NN" }), company("2"), company("3"), company("4")];
    const got = await findCompanies({ areas: [HERE], profiles: [REPAIR, { ...REPAIR, id: "again", points: 10 }], max: 2 }, { directory: over(results), refused: ["2"] });
    expect(got.companies.map((c) => [c.siren, c.profile])).toEqual([["3", "repair"], ["4", "repair"], ["1", "again"]]);
  });
});

describe("the ranking", () => {
  it("goes by the name, whatever the accents", async () => {
    const got = await find([company("1"), company("2", { nom_raison_sociale: "Mécanique Y" }), company("3", { nom_raison_sociale: "COUTURE Z" })], { not: "coutùre", hint: { words: "mecani", reason: "son nom parle de mécanique" } });
    expect(sirens(got)).toEqual(["2", "1"]);
    expect(got.left.offTopic).toBe(1);
    expect(got.companies[0]!.reasons).toEqual(["elle répare", "son nom parle de mécanique", "à 1 km du centre de Ici", "10 à 19 salariés"]);
  });
  it("gives way to the app's own", async () => {
    const got = await findCompanies({ areas: [HERE], profiles: [REPAIR] }, { directory: over([company("1"), company("2", { categorie_entreprise: "GE" })]), rank: (c) => ({ points: c.category === "GE" ? 5 : 1, reasons: [], drawbacks: [] }) });
    expect(sirens(got)).toEqual(["2", "1"]);
  });
  it("tells a company that directs from an auditor", async () => {
    const by = (qualite: string) => ({ dirigeants: [{ type_dirigeant: "personne morale", qualite }] });
    expect((await find([company("1", by("Président de SAS")), company("2", by("Commissaire aux comptes titulaire"))])).companies.map((c) => c.ledByCompany)).toEqual([true, false]);
  });
});

describe("where", () => {
  it("takes the nearest workplace of the company", async () => {
    const got = await find([company("1", { matching_etablissements: [place({ latitude: "45.05", libelle_commune: "LOIN" }), place({ libelle_commune: "PRES" })] })]);
    expect(got.companies.map((c) => [c.city, c.distanceKm])).toEqual([["PRES", 1.1]]);
  });
  it("takes whole departments when no circle is given, a place without a position too", async () => {
    const got = await find([company("1", { siege: { departement: "13" } }, { latitude: null, longitude: null })], {}, { name: "Rhône", departments: ["69"] });
    expect(got.companies[0]).toMatchObject({ distanceKm: null, headElsewhere: true, drawbacks: ["son siège est ailleurs"] });
  });
  it("measures in km", () => {
    expect(Math.round(distanceKm({ lat: 45.758, lon: 4.835 }, { lat: 48.859, lon: 2.347 }))).toBe(392);
  });
});

describe("the pages", () => {
  it("reads them all, and says when the directory gives no more", async () => {
    const seen: number[] = [];
    const directory = (pages: number) => ({ page: async (_: Record<string, string>, n = 1) => { seen.push(n); return { results: [company(String(n))], total_pages: pages }; } });
    expect((await findCompanies({ areas: [HERE], profiles: [REPAIR] }, { directory: directory(3) })).companies).toHaveLength(3);
    expect(seen.sort()).toEqual([1, 2, 3]);
    expect((await findCompanies({ areas: [HERE], profiles: [REPAIR] }, { directory: directory(400) })).cut).toEqual([{ area: "Ici", profile: "repair" }]);
  });
  it("stops at the first page that fails", async () => {
    let asked = 0;
    const directory = { page: async (_: Record<string, string>, n = 1) => { asked++; if (n > 1) throw new Error("down"); return { results: [], total_pages: 300 }; } };
    await expect(findCompanies({ areas: [HERE], profiles: [REPAIR] }, { directory })).rejects.toThrow("down");
    expect(asked).toBeLessThan(10);
  });
});

describe("the directory", () => {
  /** A service that answers in turn, and the waits it caused. */
  function service(...answers: (Response | Error)[]) {
    const asked: URL[] = [], waits: number[] = [];
    const directory = createDirectory({
      pauseMs: 0, tries: 3, wait: async (ms) => { waits.push(ms); },
      fetch: async (url) => { asked.push(new URL(String(url))); const a = answers.shift()!; if (a instanceof Error) throw a; return a; },
    });
    return { directory, asked, waits };
  }
  const page = (n: number, pages: number) => Response.json({ results: [{ siren: String(n) }], total_pages: pages });

  it("asks again after a refusal for speed or a cut, and waits as told", async () => {
    const s = service(new Response("", { status: 429, headers: { "retry-after": "7" } }), new Error("cut"), page(1, 1));
    expect((await s.directory.page({ q: "x" })).results).toHaveLength(1);
    expect(s.asked).toHaveLength(3);
    expect(s.waits[0]).toBeGreaterThan(6000);
  });
  it("gives up on a question it refuses, and after its tries", async () => {
    const bad = service(new Response("", { status: 400 }));
    await expect(bad.directory.page({})).rejects.toMatchObject({ name: "DirectoryError", status: 400 });
    expect(bad.asked).toHaveLength(1);
    const down = service(new Error("cut"), new Error("cut"), new Error("cut"));
    await expect(down.directory.page({})).rejects.toMatchObject({ status: null });
  });
  it("goes through every page of a question", async () => {
    const s = service(page(1, 2), page(2, 2)), got: string[] = [];
    for await (const c of s.directory.all({ departement: "69" })) got.push(c.siren);
    expect(got).toEqual(["1", "2"]);
    expect(s.asked.map((u) => [u.searchParams.get("departement"), u.searchParams.get("page")])).toEqual([["69", "1"], ["69", "2"]]);
  });
  it("spaces out those who ask at once", async () => {
    const waits: number[] = [];
    const directory = createDirectory({ pauseMs: 200, wait: async (ms) => { waits.push(ms); }, fetch: async () => page(1, 1) });
    await Promise.all([directory.page({}), directory.page({}), directory.page({})]);
    expect(waits.map((ms) => Math.round(ms / 200))).toEqual([1, 2]);
  });
});
