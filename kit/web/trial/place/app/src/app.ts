// The place trial's app: a notebook with pictures and labels, the same code on Node and on Workers. Invented data only.
import * as webauthn from "@simplewebauthn/server";
import { Hono } from "hono";
import { createOpening } from "@hub/web-kit/opening";
import type { SqlDb } from "@hub/web-kit/store";

interface Note {
  id: number;
  text: string;
  mood: number | null;
  author: string;
}

export function createCarnet({ db, port }: { db: SqlDb; port: number }) {
  const opening = createOpening({ db, port, name: "Carnet d'essai", cookie: "carnet", lib: webauthn });
  const app = new Hono();
  app.get("/api/health", (c) => c.json({ ok: true, app: "carnet-essai" }));
  app.route("/", opening.routes);
  app.use("/api/*", opening.guard);
  app.get("/api/notes", async (c) => c.json({ notes: await db.all<Note>("SELECT id, text, mood, author FROM notes ORDER BY id") }));
  app.get("/api/notes/:id", async (c) => {
    const note = await db.first<Note>("SELECT id, text, mood, author FROM notes WHERE id = ?", [c.req.param("id")]);
    if (!note) return c.json({ error: "not here" }, 404);
    return c.json({ ...note, labels: (await db.all<{ label: string }>("SELECT label FROM labels WHERE note = ? ORDER BY label", [note.id])).map((l) => l.label) });
  });
  app.get("/api/notes/:id/picture", async (c) => {
    // Hex, so that the same query gives the same text on SQLite and on D1.
    const p = await db.first<{ hex: string }>("SELECT hex(bytes) AS hex FROM pictures WHERE note = ?", [c.req.param("id")]);
    return p ? c.text(p.hex) : c.json({ error: "no picture" }, 404);
  });
  app.post("/api/notes", async (c) => {
    const { text, mood, labels, picture } = await c.req.json<{ text: string; mood?: number; labels?: string[]; picture?: string }>();
    const { id } = (await db.first<{ id: number }>("INSERT INTO notes (text, mood, author) VALUES (?, ?, ?) RETURNING id", [text, mood ?? null, (await opening.userOf(c))!]))!;
    await db.batch([
      ...(labels ?? []).map((label) => ({ sql: "INSERT INTO labels (note, label) VALUES (?, ?)", params: [id, label] })),
      ...(picture ? [{ sql: "INSERT INTO pictures (note, bytes) VALUES (?, unhex(?))", params: [id, picture] }] : []),
    ]);
    return c.json({ id }, 201);
  });
  app.delete("/api/notes/:id", async (c) => {
    await db.run("DELETE FROM notes WHERE id = ?", [c.req.param("id")]);
    return c.body(null, 204);
  });
  return { app, opening };
}
