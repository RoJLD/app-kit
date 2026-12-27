import { createOpeningClient } from "/kit/opening.js";

const state = document.getElementById("state");
try {
  await createOpeningClient().enter();
  const res = await fetch("/api/notes");
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  state.textContent = `${body.notes.length} notes (données inventées)`;
  for (const n of body.notes) document.getElementById("notes").append(Object.assign(document.createElement("li"), { textContent: n.text }));
} catch (e) {
  state.textContent = e.message;
}
