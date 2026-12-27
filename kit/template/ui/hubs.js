{
const ui = globalThis.hubui ||= {};
const SAFE = /^(https:\/\/[^\s@\\/?#]+|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?)([/?#]|$)/;
const add = (to, tag, attrs, text = "") => {
 const el = document.createElement(tag);
 for (const k in attrs) el.setAttribute(k, attrs[k]);
 el.textContent = text;
 return to.appendChild(el);
};

ui.hubs = (btn, { src, current, open } = {}) => {
 const pop = add(document.body, "div", { class: "ui-hubs", popover: "auto", tabindex: -1, autofocus: "" });
 const list = add(pop, "div", { role: "listbox", "aria-label": "Les hubs" });
 const said = add(pop, "p", { role: "status" });
 const say = t => said.textContent = t;
 const read = u => fetch(u).then(r => r.json());
 let rows = [], turn = 0, got, was;

 const row = hub => {
  const here = current ? hub.id === current : !!hub.self;
  const way = !here && hub.self && open;
  const a = add(list, "a", { role: "option", tabindex: -1, "aria-selected": here, target: "_blank", rel: "noopener" }, hub.label + " ");
  const state = add(a, "small");
  a.onclick = async () => {
   let why = here || a.href ? "" : hub.problem || "Rien à lancer d'ici.";
   if (way) { say("Ouverture…"); why = await way() }
   else if (why && hub.start) {
    why = "Copié, à coller";
    try { await navigator.clipboard.writeText(hub.start) } catch { why = "À lancer" }
    why += " dans PowerShell : " + hub.start;
   }
   why ? say(why) : pop.hidePopover();
  };
  a.mark = (up, says) => {
   const go = !here && up !== false && SAFE.test(hub.url);
   go ? a.href = hub.url : a.removeAttribute("href");
   a.ariaDisabled = !(go || here || way);
   state.textContent = here ? "tu es ici" : !(hub.url || way) ? "sans adresse" : up ? says || "en ligne" : up === false ? way ? "fermé" : "ne répond pas" : "";
  };
  a.mark();
  a.hub = hub.id; a.here = here;
  return a;
 };

 btn.ariaHasPopup = "listbox";
 btn.popoverTargetElement = pop;
 pop.onbeforetoggle = async e => {
  if (e.newState !== "open") return;
  const at = btn.getBoundingClientRect();
  pop.style.cssText = `--x:${at.left}px;--y:${at.bottom}px`;
  say(got ? "" : "Lecture des hubs…");
  await new Promise(requestAnimationFrame);
  ui.enter?.(pop, { from: btn });
  const me = ++turn;
  try {
   const d = await (got ||= src.trim ? read(src) : src);
   if (d !== was) { list.textContent = ""; rows = d.hubs.map(row); was = d }
   say(d.error ? (got = 0, "Liste à relire : " + d.error) : "");
  } catch { got = 0; return say("La liste ne se lit pas ici.") }
  if (pop.matches(":popover-open")) (rows.find(r => r.here) || rows[0])?.focus();
  if (src.trim) read(src + "?state=1").then(s => me === turn && rows.forEach(r => r.mark(s.states?.[r.hub], s.says?.[r.hub])), () => {});
 };
 pop.onkeydown = e => {
  const i = rows.indexOf(document.activeElement), go = /Enter| /.test(e.key);
  const to = go ? i : { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 }[e.key];
  if (e.key === "Tab") pop.hidePopover();
  if (to == null) return;
  e.preventDefault();
  rows[to]?.[go ? "click" : "focus"]();
 };
 return pop;
};
}
