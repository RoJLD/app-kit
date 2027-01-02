// {name}'s page: it asks its own server for its health and for a first read, the calls to replace with the app's own,
// shows its last data while the server is off (/kit/reads.js), registers its service worker (/sw.js, the kit's PWA piece:
// the shell offline, the install by the browser) and offers the app's notifications (the kit's push helper,
// /kit/push.js, ADR-038) when the browser and the server can.
const el = document.getElementById("health");
fetch("/api/health")
  .then((r) => r.json())
  .then((h) => { el.textContent = h.ok ? "oui" : "non"; })
  .catch(() => { el.textContent = "non (le serveur ne répond pas)"; });

// The status chip (the kit's /ui/status.js, ADR-084): online, synced, offline, error, always in the same
// corner. Once the page queues its writes in the kit's outbox, pass it so the chip counts what waits:
//   import { createOutbox, indexedDbStore, jsonSender } from "/kit/outbox.js";
//   const outbox = createOutbox({ send: jsonSender("/api/events"), store: indexedDbStore("{id}-outbox") });
//   hubui.status.mount({ outbox, keep: "/api/hub/keep" });
// keep: the switch « Laisser allumée », shown on the hub's PC only (src/node/server.ts, hubRoutes).
// Once the app has a sign-in (ADR-2026-12-24-outbox-owner), its writes are their author's: create the outbox
// with owner: null, call outbox.setOwner(<the person's id>) as soon as the server says who is signed in (at the load
// and at each sign-in; null for nobody), and await outbox.signOut({ queued: "send" }) before the server's sign-out,
// saying what it kept or dropped. A write waits for its author on this device; it never goes in another's session.
if (globalThis.hubui && globalThis.hubui.status) globalThis.hubui.status.mount({ health: "/api/health", keep: "/api/hub/keep" });

// The colours (the kit's /ui/look.js, ADR-2026-12-25-kit-look): day, night or auto, shared by the kit apps of this
// machine, and the app's palettes once web/look.json lists two or more, each with its rule in web/look.css.
if (globalThis.hubui && globalThis.hubui.look) globalThis.hubui.look.mount("#look").catch(() => undefined);

// The page first (ADR-2026-12-23-page-first-reads): what the server said last, then what it says now, and the age
// beside the data for as long as they are the last ones. Asked again at each change the status chip tells: a server that
// stops under an open page, or is back. Once the app has a sign-in, wait for reads.clear() at each sign-in and sign-out,
// and say so when it throws: the kept answers are one person's (the outbox's own steps are above).
import("/kit/reads.js")
  .then(async ({ ageText, createReads, indexedDbReads }) => {
    const reads = createReads({ store: indexedDbReads("{id}-reads") });
    const hello = document.getElementById("hello");
    const age = document.getElementById("hello-age");
    let since = ""; // when the server gave what is shown, once that is old
    const showAge = () => { age.textContent = since ? `Dernières données, ${ageText(since) || "de date inconnue"}.` : ""; };
    const show = (read) => {
      hello.textContent = read.data.text;
      since = read.stale ? read.at : "";
      showAge();
    };
    // Nothing to show, or no longer: what the server refuses leaves the screen as it left the device.
    const showNone = (error) => {
      hello.textContent = error.status ? `pas de donnée (le serveur a répondu ${error.status})` : "aucune donnée gardée sur cet appareil";
      since = "";
      showAge();
    };
    const refresh = () => reads.get("/api/hello").then(show).catch(showNone);
    document.addEventListener("hubui:status", refresh);
    setInterval(showAge, 30_000);
    // (an answer kept by an older version of the page may not be drawable: the server is asked all the same)
    await reads.last("/api/hello").then((last) => { if (last) show(last); }).catch(() => undefined);
    await refresh();
  })
  .catch(() => undefined);

// A version that is out (ADR-2026-12-26-kit-update-notice): a band at the top, its news, « Mettre à jour et relancer ».
import("/kit/update.js").then(({ mountUpdate }) => mountUpdate()).catch(() => undefined);

// The browser installs the app and opens it offline (ADR-028); a refusal (a browser without it) changes nothing.
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);

// The notifications: shown only where they can work (a secure page, a service worker, the server's key). The
// permission is asked from the click alone. Loaded apart, so the page works when the module is missing.
import("/kit/push.js")
  .then(async (push) => {
    if (!push.pushSupported()) return;
    const state = await push.pushState();
    if (!state.publicKey) return;
    const $ = (id) => document.getElementById(id);
    const show = async (note) => {
      const on = !!(await push.currentSubscription());
      $("push-state").textContent = note || (on ? "actives sur cet appareil" : push.permission() === "denied" ? "refusées dans ce navigateur" : "désactivées");
      $("push-on").hidden = on;
      $("push-off").hidden = !on;
      $("push-test").hidden = !on || !state.sending;
    };
    // Each button follows the kit's convention (hubui.act, kit/template/ui/hubui.js): busy from the click until the
    // browser and the server answer, the outcome written in place in the state line (role=status), ✓ or ✕ before it.
    const act = (id, fn, ok) => hubui.act($(id), fn, { status: $("push-state"), ok: () => show(ok), error: (e) => show(e.message) });
    act("push-on", () => push.subscribe({ label: navigator.platform || "" }));
    act("push-off", () => push.unsubscribe());
    act("push-test", () => push.sendTest(), "actives ; notification de test envoyée");
    await show();
    // It enters as everything the kit shows does (ui/motion.js, ADR-072), never a cold pop.
    if (window.hubui && window.hubui.enter) window.hubui.enter($("push"));
    else $("push").hidden = false;
  })
  .catch(() => undefined);

// The other ways to be told (ADR-2026-12-25-kit-alerts-and-ai-choice): ntfy, Telegram, a mail, and their setting on
// the app's own PC. The section stays hidden when the server offers none.
// An app that uses an AI lets its owner choose who provides it the same way: createAiChoice on the server
// (vendor/hub-web-kit/README.md, « The choice of a provider »), then mountAiChoice("#ai") from /kit/ai-choice.js here.
import("/kit/alerts.js").then(({ mountAlerts }) => mountAlerts("#alerts")).catch(() => undefined);

// When the data was last copied on this computer, and where. Hidden on another device.
import("/kit/copies.js").then(({ mountCopies }) => mountCopies("#copies")).catch(() => undefined);
