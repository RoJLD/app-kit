// The probe's typing pass (./probe.ts, request key typing): what someone typed and did not save must still be
// there after a click elsewhere on the screen. A page that draws itself again from its saved data (an innerHTML, a
// replaceChildren) empties every field on the way, and a probe that never types cannot see it (found by hand on a
// plant's card, whose « just right » button emptied the name being changed).
//
// Each distinct button of the page gets a fresh load: every field in reach is filled with a value that is not the
// page's, the button is clicked, the fields are read again. A field is lost when it is still shown and holds what the
// page had drawn, or nothing. It is not lost when:
//   - a request the click sent carried the value and was accepted: the field was saved, so its form may start again;
//   - it holds a third value: the button filled it (a « today », a +, another record opened in the same form);
//   - it is no longer shown: its screen was closed (a screen that comes back emptied later is not seen);
//   - the page asked first, before it was left (beforeunload);
//   - its button says it empties: a reset, a word of GIVES_UP, or a selector of the page's resets. Not clicked at all.
//
// A click that loads the same page again (a reload, a form sent the browser's own way, another ?query) is read on the new document.
//
// Changing a field may draw the page again too (a filter): the fields that emptied are by_typing, then filled again.
//
//   row.typing { fields, clicked, lost: [{ button, path, fields: [name] }], by_typing?: [name], skipped: [button], partial? }

/** What the page sent, and whether it was accepted. unread: it had a body that the browser does not give (a file). */
export interface Sent { body: string; ok: boolean; unread?: boolean }
/** A field filled: its name (the rest tells apart those that share it), what the page had drawn and what was typed. */
export interface Filled { name: string; near?: string; nth?: number; rank?: number; of?: number; type: string; was: string | boolean; v: string | boolean }
export interface Typing {
  fields: number;
  clicked: number;
  lost: { button: string; path: string; fields: string[] }[];
  by_typing?: string[];
  skipped: string[];
  partial?: string;
}
interface Pass {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ev: (expression: string) => Promise<any>;
  load: () => Promise<unknown>;
  rest: () => Promise<unknown>;
  /** After a click: "same" document, "again" (this page loaded anew, ready), "left" (another page), "asked" (left after a beforeunload question). */
  where: () => Promise<"same" | "again" | "left" | "asked">;
  click: () => Promise<boolean>;
  sent: Sent[];
  scope: string | undefined;
  resets: readonly string[] | undefined;
  budgetMs: number;
}

/** The buttons that give up what is typed, by their first word (the apps' French, and English). */
export const GIVES_UP = "^(annuler|effacer|vider|réinitialiser|supprimer|cancel|clear|reset|delete|discard)(?![a-zà-ÿ])";
const BUTTONS = "button,summary,input[type=button],input[type=submit],input[type=reset],[role=button],[role=tab],[role=menuitem],[role=switch]";
const NOT_TYPED = ["file", "range", "button", "submit", "reset", "hidden", "image", "radio"];

// In the page: the fields and the buttons someone can reach (shown, enabled, not behind an open modal dialog), and a
// name for each that survives a redraw.
const REACH = (scope?: string) => `
  const root = ${scope ? `document.querySelector(${JSON.stringify(scope)})` : "document.body"} || document.body;
  const modal = [...document.querySelectorAll('dialog:modal')].pop() || null;
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width >= 2 && r.height >= 2 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[hidden],[inert],.hk-bar,.hk-panel'); };
  const reach = (sel) => [...root.querySelectorAll(sel)].filter((e) => (!modal || modal.contains(e)) && !e.matches(':disabled,[aria-disabled=true]') && shown(e));
  const words = (e) => (e.getAttribute('aria-label') || e.innerText || e.value || e.title || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
  const path = (e) => { const out = []; for (let x = e; x && x !== document.body && out.length < 6; x = x.parentElement) {
    let s = x.tagName.toLowerCase(); if (x.id) { out.unshift(s + '#' + CSS.escape(x.id)); break; }
    const sib = x.parentElement ? [...x.parentElement.children].filter((y) => y.tagName === x.tagName) : [];
    if (sib.length > 1) s += ':nth-of-type(' + (sib.indexOf(x) + 1) + ')'; out.unshift(s); } return out.join(' > '); };
  const fields = () => reach('input,select,textarea').filter((e) => !e.readOnly && !${JSON.stringify(NOT_TYPED)}.includes(e.type));
  const nameOf = (e) => e.id ? '#' + CSS.escape(e.id) : e.name ? e.tagName.toLowerCase() + '[name=' + JSON.stringify(e.name) + ']' : path(e);
  const valueOf = (e) => e.type === 'checkbox' ? e.checked : e.value;
  // Fields may share a name: told apart by what is around them (an id, a row's data-id or data-key, a form's data-), then by
  // their order there. So a row is found where it went, and another screen's field is not taken for this one.
  const around = (e) => { const out = []; for (let x = e.parentElement; x && x !== document.body; x = x.parentElement) {
    if (x.getAttribute('id')) { out.push('#' + x.getAttribute('id')); break; }
    for (const n of x.getAttributeNames()) if (n === 'data-id' || n === 'data-key' || (x.localName === 'form' && n.startsWith('data-'))) out.push(n + '=' + x.getAttribute(n)); } return out.join(' '); };
  const named = (name) => { try { return [...root.querySelectorAll(name)]; } catch { return []; } };
  const alike = (name, near) => named(name).filter((x) => name[0] === '#' || around(x) === near);
  // What is around it changed with the drawing (a form that says it is busy): its order among all, when there are as many.
  const at = (t) => { const near = alike(t.name, t.near); if (near.length) return near[t.nth] || null; const all = named(t.name); return all.length === t.of ? all[t.rank] : null; };
  const whereIs = (e) => { const name = nameOf(e), near = around(e), all = named(name); return { name, near, nth: Math.max(0, alike(name, near).indexOf(e)), rank: all.indexOf(e), of: all.length }; };
  // One button of each action: the page's own word for it (data-a, data-action, data-act), else its id, name or text.
  const actionOf = (e) => { const d = e.dataset; const w = d.a || d.action || d.act || e.id || e.name || words(e).replace(/\\d+/g, '#'); return e.tagName.toLowerCase() + ' ' + w; };`;

/** In the page: how many fields are in reach, and one button of each action. */
export function reachable(scope?: string, resets: readonly string[] = []): string {
  return `(() => {${REACH(scope)}
  const RESETS = ${JSON.stringify(resets)}, GIVES_UP = new RegExp(${JSON.stringify(GIVES_UP)}, 'i');
  const seen = new Map();
  for (const e of reach(${JSON.stringify(BUTTONS)})) {
    const action = actionOf(e);
    if (!seen.has(action)) seen.set(action, { action, text: words(e) || action, path: path(e), givesUp: e.type === 'reset' || GIVES_UP.test(words(e)) || RESETS.some((r) => e.matches(r)) });
  }
  return { fields: fields().length, buttons: [...seen.values()] };
})()`;
}

/** In the page: every field in reach filled as someone would (its input and change events sent). */
export function fillAll(scope?: string): string {
  return `(async () => {${REACH(scope)}
  const FIXED = { date: '2001-02-03', time: '03:07', month: '2001-02', week: '2001-W05', 'datetime-local': '2001-02-03T03:07', color: '#123457' };
  const set = (e, key, v) => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), key).set.call(e, v);
  let n = 0;
  const typed = window.__hubTyped = [];
  for (const [first, place] of fields().map((e) => [e, whereIs(e)])) {
    // Filling the one before may have drawn this one again: what someone types goes into the field on the screen.
    const e = first.isConnected ? first : at(place);
    if (!e || !shown(e)) continue;
    const was = valueOf(e);
    n++;
    if (e.type === 'checkbox') set(e, 'checked', !e.checked);
    else if (e.tagName === 'SELECT') { const o = [...e.options].find((x) => !x.disabled && x.value !== e.value); if (!o) continue; set(e, 'value', o.value); }
    else if (e.type === 'number') {
      // a number of the field's own range that no other field holds, as far as the range allows
      const step = Number(e.step) || 1, min = e.min === '' ? 0 : Number(e.min), max = e.max === '' ? Infinity : Number(e.max);
      let v = min + step * (30 + n); if (v > max) v = max; if (String(v) === was) v -= step;
      set(e, 'value', String(v));
    } else {
      let v = FIXED[e.type] || 'typed' + n + 'x'; if (e.type === 'email') v += '@example.org'; if (e.type === 'url') v = 'https://example.org/' + v;
      if (e.maxLength > 0) v = v.slice(0, e.maxLength);
      set(e, 'value', v);
    }
    const v = valueOf(e);
    if (v === was || v === '') continue;
    typed.push({ ...place, type: e.tagName === 'SELECT' ? 'select' : e.type, was, v });
    for (const t of ['input', 'change']) e.dispatchEvent(new Event(t, { bubbles: true }));
    // No one changes two fields in the same instant: the page takes this one, up to its next frame, before the next.
    await new Promise((r) => { setTimeout(r, 50); requestAnimationFrame(() => setTimeout(r, 0)); });
  }
  return typed.length;
})()`;
}

/** In the page: the fields the filling of another one emptied (filled again), those that hold it, and the button to click as unit 0. */
export function aim(scope: string | undefined, action: string): string {
  return `(() => {${REACH(scope)}
  const holds = (t) => { const e = at(t); return !!e && valueOf(e) === t.v; };
  const emptied = window.__hubTyped.filter((t) => { const e = at(t); return e && shown(e) && !holds(t) && (valueOf(e) === t.was || valueOf(e) === ''); });
  for (const t of emptied) { const e = at(t); if (t.type === 'checkbox') e.checked = t.v; else e.value = t.v; }
  window.__hubTyped = window.__hubTyped.filter(holds);
  const e = reach(${JSON.stringify(BUTTONS)}).find((x) => actionOf(x) === ${JSON.stringify(action)});
  window.__hubClicks.units = [e];
  return { found: !!e, typed: window.__hubTyped, emptied: emptied.map((t) => t.name) };
})()`;
}

/** In the page: the fields still shown that hold the page's value again, or nothing. typed: what was typed, given again to a new document. */
export function readBack(scope?: string, typed?: readonly Filled[]): string {
  return `(() => { ${typed ? `window.__hubTyped = ${JSON.stringify(typed)};` : "if (!window.__hubTyped) return null;"} ${REACH(scope)}
  // bridged: what the page told a caller's stand-in for its server (./probe.ts, Hooks.install), which no network event shows
  return { bridged: window.__hubClicks.bridged || [], emptied: window.__hubTyped.filter((t) => { const e = at(t); if (!e || !shown(e)) return false; const now = valueOf(e); return now !== t.v && (now === t.was || now === ''); }) };
})()`;
}

/** The fields emptied that no accepted request carried. sent: [{ body, ok }]. */
export function lostOf(emptied: readonly Filled[], sent: readonly Sent[]): Filled[] {
  if (sent.some((r) => r.ok && r.unread)) return []; // saved, as far as can be told
  const bodies = sent.filter((r) => r.ok && r.body).map((r) => { let b = r.body; try { b += "\n" + decodeURIComponent(b.replace(/\+/g, " ")); } catch { /* not a form's body */ } return b; });
  const carried = (v: string | boolean) => bodies.some((b) => new RegExp(`(?<![\\w.])${String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.])`).test(b));
  const saved = new Set(emptied.filter((t) => t.type !== "checkbox" && carried(t.v)));
  // a tick has no word of its own in a request: saved with the fields saved beside it
  return emptied.filter((t) => !saved.has(t) && !(t.type === "checkbox" && saved.size));
}

/**
 * The pass over one page. ctx: { ev, load, rest, where, click, sent, scope, resets, budgetMs }: load() brings the page back to
 * rest, rest() waits until it stops changing, click() clicks unit 0 and waits for what it set going, answering false
 * when it could not be clicked; sent holds the requests of the page, emptied before each click. An error on the way cuts
 * the pass short (partial): what was found before it is kept, and the caller's other passes go on.
 */
export async function typingPass({ ev, load, rest, where, click, sent, scope, resets, budgetMs }: Pass): Promise<Typing> {
  const started = Date.now();
  const { fields, buttons }: { fields: number; buttons: { action: string; text: string; path: string; givesUp: boolean }[] } = await ev(reachable(scope, resets));
  const out: Typing = { fields, clicked: 0, lost: [], skipped: buttons.filter((b) => b.givesUp).map((b) => b.text) };
  if (!fields) return out;
  let first = true;
  const byTyping = new Set<string>();
  for (const b of buttons) {
    if (b.givesUp) continue;
    if (Date.now() - started > budgetMs) { out.partial = `the typing pass's budget (${budgetMs} ms) ran out after ${out.clicked} click(s)`; break; }
    try {
      if (!first) await load();
      first = false;
      await ev(fillAll(scope));
      await rest();
      const at: { found: boolean; typed: Filled[]; emptied: string[] } = await ev(aim(scope, b.action));
      for (const name of at.emptied) byTyping.add(name);
      if (!at.found || !at.typed.length) continue;
      sent.length = 0;
      if (!(await click())) { out.skipped.push(b.text); continue; }
      out.clicked++;
      const now = await where();
      if (now === "left" || now === "asked") continue;
      const back: { emptied: Filled[]; bridged: Sent[] } | null = await ev(readBack(scope, now === "again" ? at.typed : undefined));
      const lost = back ? lostOf(back.emptied, [...sent, ...back.bridged]) : [];
      if (lost.length) out.lost.push({ button: b.text, path: b.path, fields: [...new Set(lost.map((t) => t.name))] });
    } catch (e) {
      out.partial = `the typing pass stopped at "${b.text}": ${e instanceof Error ? e.message : String(e)}`;
      break;
    }
  }
  if (byTyping.size) out.by_typing = [...byTyping];
  return out;
}
