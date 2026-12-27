// The words of a hub's page (/kit/hub-page.js); its elements are tried in a browser by the hubs themselves.
import { describe, expect, it } from "vitest";
import { count, day, failure, lasted, plain, stateOf } from "../src/client/hub-page.js";

const age = () => "il y a 5 minutes";
const answer = (more: Record<string, unknown> = {}) => ({ program: "la commande brain", at: "2026-05-01T08:00:00Z", took_ms: 171_000, reading: "no", error: null, data: {}, ...more });

describe("the words of a hub's page", () => {
  it("says what is known of an answer", () => {
    expect(stateOf(null, { age })).toEqual({ tone: "busy", text: "Ouverture…" });
    expect(stateOf(answer(), { age })).toEqual({ tone: "ok", text: "Lu il y a 5 minutes." });
    expect(stateOf(answer({ reading: "running" }), { age }).text).toBe("Lu il y a 5 minutes. Relecture en cours (la dernière a pris 2 min 51 s).");
    expect(stateOf(answer({ at: null, data: null, reading: "queued" }), { age }).text).toBe("Première lecture en attente de son tour : l'état est encore inconnu.");
  });

  it("never shows a failure as an empty hub", () => {
    const error = { at: "2026-05-01T08:05:00Z", code: "exit", detail: 2 };
    expect(stateOf(answer({ error }), { age })).toEqual({ tone: "bad", text: "La dernière relecture a échoué : la commande brain a échoué (code 2). Ce qui est affiché a été lu il y a 5 minutes." });
    expect(stateOf(answer({ at: null, data: null, error }), { age }).text).toContain("L'état est inconnu.");
    expect(stateOf(null, { away: true, age }).text).toContain("Rien n'est gardé sur cet appareil");
    expect(stateOf(answer(), { broken: true, age }).text).toContain("ne sait pas afficher la réponse lue il y a 5 minutes");
    for (const code of ["missing", "hub", "timeout", "exit", "unreadable", "format", "setting"]) expect(failure({ code, detail: 1 }, "la commande brain")).toContain("la commande brain");
  });

  it("writes figures, days and durations in French", () => {
    expect([count(0, "essai"), count(1, "essai"), count(2, "essai")]).toEqual(["0 essai", "1 essai", "2 essais"]);
    expect([day("2026-12-03"), day("2026-12-03T10:00:00Z"), day("bientôt")]).toEqual(["3 décembre 2026", "3 décembre 2026", "bientôt"]);
    expect([lasted(45_000), lasted(3_900_000)]).toEqual(["45 s", "1 h 05"]);
    expect(plain("Évaluée À JOUR")).toBe("evaluee a jour");
  });
});
