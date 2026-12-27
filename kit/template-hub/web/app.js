// {name}'s page: a hub's bar, whose name opens the menu of hubs, then its panels (/kit/hub-page.js), each on its last
// answer at once and saying in words what is known of it. `draw` holds one function per read of src/reads.ts; the first
// one is there to be replaced. createList, in the same module, is a list one searches, filters and opens in place.
const byId = (id) => document.getElementById(id);

// The menu of hubs, loaded at the first click.
import("/kit/hubs.js").then(({ hubMenu }) => hubMenu(byId("hub"), { current: "{id}" })).catch(() => undefined);

// A server that does not answer, and how to start it.
const health = () =>
  fetch("/api/health", { cache: "no-store" }).then((r) => r.ok, () => false).then((ok) => {
    byId("start").textContent = ok ? "" : "Ce hub ne répond pas. Pour le démarrer, dans le dossier de Hub d'apps : .\\hub.ps1 launch {id}";
    byId("start").hidden = ok;
  });
health();
document.addEventListener("hubui:status", health);

// The status chip, always in the same corner, with the switch « Laisser allumée » on the hub's PC.
if (globalThis.hubui?.status) globalThis.hubui.status.mount({ health: "/api/health", keep: "/api/hub/keep" });
// The colours: day, night or auto, shared by the kit apps of this machine, and this hub's palettes.
if (globalThis.hubui?.look) globalThis.hubui.look.mount("#look").catch(() => undefined);

import("/kit/hub-page.js").then(({ el, mountPanels }) => mountPanels({
  hub: "{id}",
  draw: {
    first: (data, content) => content.replaceChildren(el("p", { class: "lead" }, `Première lecture : ${data.text}`)),
  },
})).catch(() => undefined);

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
