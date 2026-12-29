// The probe's pass on a slow server (./probe.ts, request key slow_ms; probeApp's `slow`): what someone types must be saved
// though the server has not answered the change before it. The typing pass (./typing.ts) looks at the page; this one
// loads it again and looks at what is kept.
//
// The same gestures are played twice: in a hurry on a server that takes its time over each change, and calmly on one that
// answers at once. What the calm gestures leave saved, or shown, and the hurried ones do not, is lost. So the app says
// nothing of what it saves: a form's field, a filter and a button that rightly changes a value are the same both ways.
// A loss is said once seen in a hurry, not calmly, not calmly again, and in a hurry again.
//
// For each distinct button of the page, two orders: the fields filled then the button at once, the button then the fields
// at once. With `leaves`, also: the fields filled, then the page closed at once; one that asks before it is left
// (beforeunload) loses nothing.
//
// The server takes slow_ms over a change, a third of it over the next: two sent together arrive in the other order, as on
// two connections of a phone. A page that sends one change after the other sees no difference.
//
//   row.slow { fields, clicked, lost: [{ button, order, fields: [name], shown? }], skipped, untried?, partial? }
//     shown: these were never to be saved by themselves (a form being filled); they went from the page.
//
// Not seen: what the app keeps on the device alone (each load is a first visit), and a word typed that its field has not
// said yet (a redraw under the hand: the typing pass, and ../client/typed.js).
import { fillAll, pick, reachable, readKept, valuesNow, type Filled, type Sent } from "./typing.ts";

export type Order = "before" | "after" | "leaves";
export interface Slow {
  fields: number;
  clicked: number;
  lost: { button: string; order: Order; fields: string[]; shown?: true }[];
  skipped: string[];
  untried?: string[];
  partial?: string;
}
interface Pass {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ev: (expression: string) => Promise<any>;
  load: () => Promise<unknown>;
  rest: () => Promise<unknown>;
  /** The page left at once, for an empty one. True when it asked first. */
  leave: () => Promise<boolean>;
  /** Clicks unit 0 at once, waiting for nothing; false when it could not be clicked. */
  hit: () => Promise<boolean>;
  /** After a click: this page still, loaded again or not; false when it is another one. */
  here: () => Promise<boolean>;
  sent: (Sent & { done?: boolean })[];
  /** How long the server takes over a change from now on; 0 answers at once. */
  slow: (ms: number) => Promise<unknown>;
  slowMs: number;
  scope: string | undefined;
  resets: readonly string[] | undefined;
  leaves: boolean;
  budgetMs: number;
  onStart?: (found: Slow) => void;
}
/** One field after a run: found again once the page is loaded anew, and on the page just before. */
interface Fate { name: string; stored: boolean; shown: boolean }
type Run = Map<string, Fate>;

/** Nothing sent, nothing waited for during this long: the page has said all it had to. */
const SILENT_MS = 800;
/** The longest wait for the answers of one run. */
const ANSWERS_MS = 30_000;
/** Between two fields filled calmly: on a server that answers at once, each is saved and drawn before the next. */
const CALM_MS = 300;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The fields that the calm runs keep and the hurried ones lose, `shown` for those that no run saves. */
export function lostBetween(hurried: readonly Run[], calm: readonly Run[]): { stored: string[]; shown: string[] } {
  const out = { stored: new Set<string>(), shown: new Set<string>() };
  for (const [key, first] of hurried[0] ?? []) {
    const slow = hurried.map((r) => r.get(key)), quiet = calm.map((r) => r.get(key));
    if (!quiet.length || !slow.every((f) => f) || !quiet.every((f) => f)) continue; // a field one of the runs had not
    if (quiet.every((f) => f!.stored)) { if (slow.every((f) => !f!.stored)) out.stored.add(first.name); }
    else if (quiet.every((f) => f!.stored || f!.shown) && slow.every((f) => !f!.stored && !f!.shown)) out.shown.add(first.name);
  }
  return { stored: [...out.stored], shown: [...out.shown] };
}

export async function slowPass({ ev, load, rest, leave, hit, here, sent, slow, slowMs, scope, resets, leaves, budgetMs, onStart }: Pass): Promise<Slow> {
  const started = Date.now();
  const { fields, buttons }: { fields: number; buttons: { action: string; text: string; givesUp: boolean }[] } = await ev(reachable(scope, resets));
  const out: Slow = { fields, clicked: 0, lost: [], skipped: buttons.filter((b) => b.givesUp).map((b) => b.text) };
  onStart?.(out);
  if (!fields) return out;
  let round = 0;

  /** Waits until the page has nothing left to send. False when an answer never came. */
  const quiet = async () => {
    const over = Date.now() + ANSWERS_MS;
    let last = Date.now(), seen = sent.length;
    while (Date.now() < over) {
      const waiting = sent.some((q) => q.done === false);
      if (waiting || sent.length !== seen) { last = Date.now(); seen = sent.length; }
      else if (Date.now() - last > SILENT_MS) return true;
      await sleep(50);
    }
    return false;
  };
  const read = async (typed: readonly Filled[]): Promise<boolean[]> => (await ev(readKept(scope, typed)).catch(() => null)) ?? typed.map(() => false);
  /** One run: null when its gestures could not be made, or its page not be read again. */
  const run = async (action: string | null, order: Order, hurried: boolean): Promise<Run | null> => {
    await slow(0);
    await load();
    const drawn = new Map<string, string | boolean>(await ev(valuesNow(scope)));
    sent.length = 0;
    await slow(hurried ? slowMs : 0);
    const fill = async (): Promise<Filled[]> => { await ev(fillAll(scope, round++, hurried ? undefined : CALM_MS)); if (!hurried) { await quiet(); await rest(); } return ev("window.__hubTyped"); };
    const click = async () => (await ev(pick(scope, action!))) && (await hit());
    let typed: Filled[] = [];
    try {
      if (order !== "after") typed = await fill();
      if (action !== null && !(await click())) return null;
      if (order === "after") { if (!hurried) { await quiet(); await rest(); } if (!(await here())) return null; typed = await fill(); }
    } catch { return null; } // another document came under the gestures
    let shown = typed.map(() => false);
    if (order === "leaves" && hurried) { if (await leave()) return new Map(); await sleep(slowMs + SILENT_MS); } // asked first: someone stays
    else {
      if (!(await quiet())) return null;
      if (await here()) { await rest().catch(() => undefined); shown = await read(typed); }
    }
    await slow(0);
    try { await load(); } catch { return null; } // the record its steps open is gone: nothing to read
    const stored = await read(typed);
    // a value that the page held before anyone typed it proves nothing (a choice of two, in another record's form)
    return new Map(typed.map((t, i) => [JSON.stringify([t.name, t.near, t.nth]), { name: t.name, stored: stored[i]!, shown: shown[i]!, v: t.v }] as const).filter(([key, f]) => drawn.get(key) !== f.v));
  };

  const untried = new Set<string>();
  /** The four runs of one order, the last three only when the first one lost something. */
  const tryOne = async (b: { action: string | null; text: string }, order: Order, alone: Run | null) => {
    const first = await run(b.action, order, true);
    if (first && order === "leaves" && !first.size) return;
    if (!first?.size) { if (order !== "after") untried.add(b.text); return; }
    out.clicked++;
    if (![...first].some(([key, f]) => !f.stored && (!f.shown || alone?.get(key)?.stored))) return;
    const hurried = [first], calm: Run[] = [];
    for (const hurry of [false, false, true]) {
      const next = await run(b.action, order, hurry);
      if (!next) return;
      (hurry ? hurried : calm).push(next);
      const found = lostBetween(hurried, calm);
      if (!found.stored.length && !found.shown.length) return;
      if (hurry) {
        if (found.stored.length) out.lost.push({ button: b.text, order, fields: found.stored });
        if (found.shown.length) out.lost.push({ button: b.text, order, fields: found.shown, shown: true });
      }
    }
  };
  let at = "";
  try {
    // what each field saves by itself: those of a form save nothing, and are not to be tried calmly at each button
    const alone = await run(null, "before", false);
    if (leaves) await tryOne({ action: null, text: "" }, "leaves", alone);
    for (const b of buttons.filter((x) => !x.givesUp)) for (const order of ["before", "after"] as const) {
      at = b.text;
      if (Date.now() - started > budgetMs) throw new Error(`its budget (${budgetMs} ms) ran out`);
      await tryOne(b, order, alone);
    }
  } catch (e) { out.partial = `the slow server's pass stopped${at && ` at "${at}"`}: ${e instanceof Error ? e.message : String(e)}`; }
  finally { await slow(0).catch(() => undefined); }
  if (untried.size) out.untried = [...untried];
  return out;
}
