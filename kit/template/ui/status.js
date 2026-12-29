/* The hub kit's status chip (ADR-084). A classic script, no build step: <script src="/ui/status.js"></script> sets
   globalThis.hubui.status (the object hubui.js fills, reused, never replaced). Load tokens.css and base.css first.

   - hubui.status.mount(opts): the chip, one per page, in a fixed place (the bottom corner at the start of the line,
     the devkit's bar being at the other): online, synced, offline with N waiting in the outbox, error. It reads the
     browser's online and offline events, the app's health (GET /api/health, every 30 s, at once when the page comes
     back to the front or the network back) and the outbox's state (@hub/web-kit's outbox.subscribe, web-kit 0.9.0).
     A change of state fades its label in and turns its colours on the motion tokens; its box never moves (it is
     anchored at its start corner, one line high), so it shifts nothing, the chip included (the devkit's CLS, ADR-064).
   - hubui.status.model(input): the state from its sources, pure; the chip's words and the page-first item's start
     button read it.
   - Each change is told on the document as a `hubui:status` event, its detail the model.
   - opts.keep ("/api/hub/keep", @hub/web-kit/hub/node; kit 0.30.0, ADR-2026-12-16-keep-on-switch): a button in
     the chip opens a small panel with the switch « Laisser allumée », whether this app's server starts with the session
     on this PC. Shown only where the server says the hub can do it (this PC, an app the hub started); nothing else in
     the page changes where it cannot.
   Every word is written with textContent. */
(function (root) {
  "use strict";
  var hubui = root.hubui || (root.hubui = {});
  var status = hubui.status || (hubui.status = {});
  var doc = root.document;

  status.version = "1";
  status.text = Object.assign({
    online: "En ligne",
    synced: "Synchronisé",
    offline: "Hors ligne",
    error: "Erreur",
    sending: "Envoi",
    waiting: function (n) { return n + " en attente"; },
    refused: function (n) { return n + (n > 1 ? " refusés" : " refusé"); },
    network: "le réseau est coupé",
    down: "le serveur ne répond pas",
    answered: function (code) { return "le serveur a répondu " + code; },
    unhealthy: "le serveur se dit en panne",
    name: "État de l'app",
    keep: "Laisser allumée",
    keepOn: "L'app reste allumée sur ce PC.",
    keepLogon: "L'app démarre avec ta session, sur ce PC.",
    keepNoLogon: "L'app reste allumée. Pour qu'elle démarre avec ta session, lance une fois .\\install.ps1 -Apply dans le hub.",
    keepOff: "L'app s'arrête au prochain redémarrage de ce PC.",
    keepBusy: "Enregistrement…",
    keepSaved: "C'est enregistré.",
    keepSavedBut: function (why) { return "C'est enregistré, mais : " + why; },
    keepFailed: function (why) { return "Pas enregistré : " + why; }
  }, status.text || {});

  /**
   * The state from its sources:
   *   network: false when the browser says it is offline;
   *   server: "up", "down" (no answer), "error" (an answer that is a failure) or "unknown" (not asked yet);
   *   why: the server's failure in words;
   *   outbox: the outbox's state ({ pending, flushing, error, refused }) or null for a page without one.
   * Answers { state, label, detail, pending }: state is one of online, synced, offline, error. Offline wins (nothing
   * else can be known), then an error, then the queue: synced only for a page with an outbox, its queue empty.
   */
  status.model = function (input) {
    var t = status.text;
    var i = input || {};
    var box = i.outbox || null;
    var pending = box ? Math.max(0, Number(box.pending) || 0) : 0;
    var refused = box ? Math.max(0, Number(box.refused) || 0) : 0;
    var waiting = pending ? " · " + t.waiting(pending) : "";
    if (i.network === false) return { state: "offline", label: t.offline + waiting, detail: t.network, pending: pending };
    if (i.server === "down") return { state: "offline", label: t.offline + waiting, detail: i.why || t.down, pending: pending };
    if (i.server === "error") return { state: "error", label: t.error + waiting, detail: i.why || t.unhealthy, pending: pending };
    if (refused) return { state: "error", label: t.error + " · " + t.refused(refused), detail: t.refused(refused), pending: pending };
    if (box && box.flushing) return { state: "online", label: t.sending + waiting, detail: "", pending: pending };
    if (pending) return { state: "online", label: t.online + waiting, detail: "", pending: pending };
    if (box && i.server !== "unknown") return { state: "synced", label: t.synced, detail: "", pending: 0 };
    return { state: "online", label: t.online, detail: "", pending: 0 };
  };

  var mounted = null;

  /**
   * The switch « Laisser allumée »: a button in the chip, kept before the label (the chip's last child) and shown after
   * it, and its panel, a native popover. Nothing is added until the server says the switch is available here. The
   * switch moves when the write is confirmed, never before.
   */
  function keepSwitch(el, url, fetchFn) {
    var t = status.text;
    var button = null, panel = null, sw = null, note = null, said = null;
    var on = false, logon = "", busy = false, gone = false;

    function ask(init) {
      return Promise.resolve()
        .then(function () { return fetchFn(url, Object.assign({ cache: "no-store", credentials: "same-origin" }, init || {})); })
        .then(function (res) { return res.json(); });
    }

    function make(tag, cls, parent) {
      var n = doc.createElement(tag);
      n.className = cls;
      parent.appendChild(n);
      return n;
    }

    function build() {
      panel = make("div", "ui-status-panel", doc.body);
      panel.id = "ui-status-panel";
      panel.setAttribute("popover", "auto");
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", t.name);
      sw = make("button", "ui-switch", panel);
      sw.setAttribute("type", "button");
      sw.setAttribute("role", "switch");
      make("span", "ui-switch-track", sw).setAttribute("aria-hidden", "true");
      make("span", "ui-switch-label", sw).textContent = t.keep;
      note = make("p", "ui-status-note", panel);
      said = make("p", "ui-status-said", panel);
      said.setAttribute("role", "status");
      sw.addEventListener("click", change);
      // The setting may have changed on the hub's page since: read again each time the panel opens.
      panel.addEventListener("toggle", function (e) { if (e.newState === "open" && !busy) { said.textContent = ""; read(); } });
      button = doc.createElement("button");
      button.className = "ui-status-keep";
      button.setAttribute("type", "button");
      button.setAttribute("popovertarget", panel.id);
      // A change of the chip's state is told alone, without the button's name each time.
      el.setAttribute("aria-atomic", "false");
      var label = el.lastChild;
      el.removeChild(label);
      el.appendChild(button);
      el.appendChild(label);
    }

    function draw() {
      if (!button) build();
      sw.setAttribute("aria-checked", String(on));
      if (busy) sw.setAttribute("aria-busy", "true");
      else sw.removeAttribute("aria-busy");
      var words = !on ? t.keepOff : logon === "in place" ? t.keepLogon : logon === "missing" ? t.keepNoLogon : t.keepOn;
      note.textContent = words;
      button.setAttribute("data-on", String(on));
      button.setAttribute("aria-label", t.keep);
      button.title = t.keep + " : " + words;
    }

    function read() {
      return ask().then(function (a) {
        if (gone || busy || !a || a.available !== true) return;
        on = a.on === true;
        logon = a.logon || "";
        draw();
      }).catch(function () { return undefined; });
    }

    function change() {
      if (busy) return Promise.resolve();
      busy = true;
      said.textContent = t.keepBusy;
      draw();
      return ask({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on: !on }) })
        .then(function (a) {
          if (a && typeof a.on === "boolean") { on = a.on; logon = a.logon || ""; }
          if (a && a.ok === true) return t.keepSaved;
          return a && a.saved === true ? t.keepSavedBut(a.why) : t.keepFailed((a && a.why) || t.down);
        }, function () { return t.keepFailed(t.down); })
        .then(function (text) {
          busy = false;
          if (gone) return;
          said.textContent = text;
          draw();
        });
    }

    return {
      read: read,
      destroy: function () {
        gone = true;
        if (button && button.parentNode) button.parentNode.removeChild(button);
        if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
      }
    };
  }

  /**
   * The chip on this page (one per page: a second call answers the first's handle).
   * opts: outbox (the app's @hub/web-kit outbox, optional), health ("/api/health"; null for a page without a server),
   * keep (the hub's switch, "/api/hub/keep"; none by default), every (ms between two health probes, 30000), timeout (ms a probe waits, 5000), flush (true: a server back flushes
   * the queue), el (an element of the page to use instead of a new one), fetch (for the tests).
   * Answers { el, state(), refresh(), destroy() }.
   */
  status.mount = function (opts) {
    if (mounted) return mounted;
    var o = opts || {};
    var nav = root.navigator || {};
    var health = o.health === undefined ? "/api/health" : o.health;
    var every = o.every > 0 ? o.every : 30000;
    var timeout = o.timeout > 0 ? o.timeout : 5000;
    var fetchFn = o.fetch || (typeof root.fetch === "function" ? root.fetch.bind(root) : null);
    var outbox = o.outbox || null;
    var src = { network: nav.onLine !== false, server: health && fetchFn ? "unknown" : "up", why: "", outbox: null };
    var flushed = null;
    var failed = null;
    var last = null;
    var stops = [];
    var probing = null;
    var gone = false;

    var el = o.el || doc.createElement("div");
    el.className = (el.className ? el.className + " " : "") + "ui-status";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.setAttribute("aria-label", status.text.name);
    var dot = doc.createElement("span");
    dot.className = "ui-status-dot";
    dot.setAttribute("aria-hidden", "true");
    el.textContent = "";
    el.appendChild(dot);
    // The devkit moves the chip from corner to corner (kit 0.83.0): it takes the focus so that a keyboard can too.
    if (!o.el && root.hubKit && typeof root.hubKit.floats === "function") {
      el.setAttribute("tabindex", "0");
      el.setAttribute("aria-keyshortcuts", "Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight");
    }
    if (!o.el) doc.body.appendChild(el);
    var keep = null;

    function render() {
      var m = status.model(src);
      var key = m.state + "|" + m.label + "|" + m.detail;
      if (key === last) return;
      var first = last === null;
      last = key;
      el.setAttribute("data-state", m.state);
      if (src.outbox && src.outbox.flushing) el.setAttribute("data-busy", "true");
      else el.removeAttribute("data-busy");
      el.title = m.detail ? m.label + " : " + m.detail : m.label;
      // A new label node: its fade-in runs again (base.css), the old one goes at once, the box stays where it is.
      var label = doc.createElement("span");
      label.className = "ui-status-label" + (first ? "" : " ui-status-swap");
      label.textContent = m.label;
      if (el.lastChild && el.lastChild !== dot) el.removeChild(el.lastChild);
      el.appendChild(label);
      if (typeof root.CustomEvent === "function" && doc.dispatchEvent) doc.dispatchEvent(new root.CustomEvent("hubui:status", { detail: m }));
    }

    function server(state, why) {
      var was = src.server;
      src.server = state;
      src.why = why || "";
      // A server found up (back, or at the page's opening) sends what waits; the outbox runs one flush at a time.
      if (state === "up" && was !== "up" && outbox && o.flush !== false && src.outbox && src.outbox.pending && !src.outbox.flushing) {
        outbox.flush().catch(function () { return undefined; });
      }
      // The page was opened from its cache while the server was down: the switch is asked for again.
      if (keep && state === "up" && (was === "down" || was === "error")) keep.read();
      render();
    }

    function probe() {
      if (gone || !health || !fetchFn) return Promise.resolve();
      if (probing) return probing;
      var ctl = typeof root.AbortController === "function" ? new root.AbortController() : null;
      var timer = ctl ? root.setTimeout(function () { ctl.abort(); }, timeout) : null;
      probing = Promise.resolve()
        .then(function () { return fetchFn(health, { cache: "no-store", credentials: "same-origin", signal: ctl ? ctl.signal : undefined }); })
        .then(function (res) {
          if (!res.ok) return server("error", status.text.answered(res.status));
          return Promise.resolve(res.json ? res.json() : null).then(
            function (body) { server(body && body.ok === false ? "error" : "up", body && body.ok === false ? status.text.unhealthy : ""); },
            function () { server("up", ""); }
          );
        })
        .catch(function () { server("down", status.text.down); })
        .then(function () {
          if (timer !== null) root.clearTimeout(timer);
          probing = null;
        });
      return probing;
    }

    function on(target, type, fn) {
      if (!target || !target.addEventListener) return;
      target.addEventListener(type, fn);
      stops.push(function () { target.removeEventListener(type, fn); });
    }

    on(root, "online", function () { src.network = true; render(); probe(); });
    on(root, "offline", function () { src.network = false; render(); });
    on(doc, "visibilitychange", function () { if (doc.visibilityState !== "hidden") probe(); });
    if (outbox && typeof outbox.subscribe === "function") {
      stops.push(outbox.subscribe(function (s) {
        src.outbox = s;
        // A flush that reached the server says it is up; one that failed says how. Each is read once: a later probe
        // that finds the server back is not undone by the same old failure told again with the next event queued.
        if (s.flushed && s.flushed !== flushed) {
          flushed = s.flushed;
          failed = null;
          if (src.server !== "up") return server("up", "");
        } else if (s.error && s.error !== failed) {
          failed = s.error;
          return server(s.error.status === 0 ? "down" : "error", s.error.status === 0 ? status.text.down : status.text.answered(s.error.status));
        }
        render();
      }));
    }
    if (health && fetchFn) {
      var tick = root.setInterval(probe, every);
      stops.push(function () { root.clearInterval(tick); });
    }
    render();
    probe();
    if (o.keep && fetchFn) {
      keep = keepSwitch(el, String(o.keep), fetchFn);
      keep.read();
    }

    mounted = {
      el: el,
      state: function () { return status.model(src); },
      refresh: probe,
      destroy: function () {
        gone = true;
        stops.splice(0).forEach(function (stop) { if (typeof stop === "function") stop(); });
        if (keep) keep.destroy();
        if (!o.el && el.parentNode) el.parentNode.removeChild(el);
        mounted = null;
      }
    };
    return mounted;
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
