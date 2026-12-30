// An invented garden, on the kit's page whose content fills the window (/ui/stage.css, /ui/stage.js): the plan is the page,
// each bed has its portrait, and the season shown gives its colours (hubui.look.follow).
const { hubui } = globalThis;
const $ = (id) => document.getElementById(id);
const SEASONS = {
  printemps: { ground: "#b9d9a0", path: "#e9dfc0", says: "Trois planches sur quatre sont semées.", beds: [["Tomates", "#3f8f3a", "#d8412f"], ["Fraises", "#5aa845", "#e5405e"], ["Carottes", "#6fb043", "#f08a24"], ["Potimarron", null, null]], todo: ["Repiquer les tomates", "Pailler les fraises"] },
  automne: { ground: "#d9b98a", path: "#f0e2c6", says: "Les courges se récoltent, le reste se repose.", beds: [["Épinards", "#2f7a4a", "#4fa56a"], ["Fraises", "#8a9a4a", "#b7a052"], ["Mâche", "#5d9a4c", "#8cc06c"], ["Potimarron", "#7a8a3a", "#e0702a"]], todo: ["Rentrer les potimarrons", "Semer la mâche", "Couvrir les fraises"] },
};
let season = "printemps", chosen = 1, room = { top: 0, right: 0, bottom: 0, left: 0 };

/** Plants in rows, in a box of this size. */
const rows = (leaf, fruit, w, h) => Array.from({ length: 24 }, (_, i) => {
  const x = ((i % 6) + 0.5) * (w / 6), y = (Math.floor(i / 6) + 0.5) * (h / 4), r = Math.min(w / 6, h / 4) * 0.4;
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="${leaf}"/><circle cx="${x + r / 3}" cy="${y - r / 4}" r="${r / 2.6}" fill="${fruit}"/>`;
}).join("");
const bed = ([, leaf, fruit], w, h) => `<rect width="${w}" height="${h}" rx="6" fill="#7a5234"/>${leaf ? rows(leaf, fruit, w, h) : ""}`;
const portrait = (b) => (b[1] ? `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 144">${bed(b, 192, 144)}</svg>`)}` : null);

/** The plan, centred in what the plate, the seasons and the sheet leave to see of it. */
function plan() {
  const s = SEASONS[season], svg = $("plan"), { width: W, height: H } = svg.getBoundingClientRect();
  if (!W || !H) return;
  const w = Math.max(80, W - room.left - room.right), h = Math.max(80, H - room.top - room.bottom), k = Math.min(w / 460, h / 380);
  const x = room.left + (w - 420 * k) / 2, y = room.top + (h - 340 * k) / 2;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = `<rect width="${W}" height="${H}" fill="${s.ground}"/><g transform="translate(${x} ${y}) scale(${k})"><rect x="-14" y="-14" width="448" height="368" rx="18" fill="${s.path}"/>${
    s.beds.map((b, i) => `<g transform="translate(${(i % 2) * 220} ${Math.floor(i / 2) * 180})">${bed(b, 200, 160)}${i === chosen ? '<rect x="-5" y="-5" width="210" height="170" rx="10" fill="none" stroke="#fff" stroke-width="5"/>' : ""}</g>`).join("")}</g>`;
}
function draw() {
  const s = SEASONS[season];
  hubui.look.follow(season);
  $("says").textContent = s.says;
  for (const b of $("seasons").children) b.setAttribute("aria-pressed", String(b.dataset.season === season));
  $("beds").replaceChildren(...s.beds.map((b, i) => {
    const li = document.createElement("li"), pick = document.createElement("button"), name = document.createElement("span");
    pick.type = "button";
    pick.setAttribute("aria-pressed", String(i === chosen));
    name.textContent = b[0];
    if (!b[1]) name.append(Object.assign(document.createElement("small"), { textContent: "Rien de semé" }));
    pick.append(hubui.portrait(b[0], portrait(b)), name);
    pick.addEventListener("click", () => { chosen = i; [...$("beds").children].forEach((x, n) => x.firstChild.setAttribute("aria-pressed", String(n === i))); plan(); });
    li.append(pick);
    return li;
  }));
  $("todo").replaceChildren(...s.todo.map((t) => Object.assign(document.createElement("li"), { textContent: t })));
  plan();
}
$("seasons").addEventListener("click", (e) => { const to = e.target.closest("button"); if (to) { season = to.dataset.season; draw(); } });
draw();
hubui.parts(".ui-parts");
hubui.stage((r) => { room = r; plan(); });
globalThis.addEventListener("resize", plan);
hubui.status.mount({ health: "/api/health" });
hubui.look.mount("#look").catch(() => undefined);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
