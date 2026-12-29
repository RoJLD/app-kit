// What {name} reads: the closed list of the programs it runs, with fixed arguments, and what it keeps of each answer. A
// hub's reads are brainCommand([...], { app: "{id}" }), hubCommand([...]) (@hub/web-kit/hub/reads), or a document of a folder
// of this machine, dataFile([...]) (@hub/web-kit/hub/files); this first one runs nothing, and is there to be replaced.
import { isRow, textOf, type HubRead } from "@hub/web-kit/hub/reads";

export interface First {
  text: string;
}

export const firstOf = (doc: unknown): First => ({ text: isRow(doc) ? textOf(doc.text) : "" });

export const reads = (): Record<string, HubRead> => ({
  first: { program: "la première lecture", run: async () => ({ text: "Bonjour" }), shape: firstOf },
});
