/* The hub kit's declarative page (ADR-087). A classic script, no build step: load tokens.css, base.css, hubui.js, hubui-forms.js (its tables,
   forms and settings, kit 0.34.0) and, when the page wants them, motion.css, motion.js and status.js; then <script src="/ui/page.js"></script>; it adds hubui.page to the same object.

   - hubui.page(el, spec, opts): draws a page from a hubui.page/v1 document, a JSON page Claude writes
     (contracts/schemas/hubui-page-1.schema.json), with the kit's pieces only: hubui.table, hubui.chart (Vega-Lite),
     hubui.stat, hubui.form, hubui.settings, buttons on hubui.act, panels entering with hubui.enter, the status chip.
     The document: v (1), title, about, panels ({name: panel}, the COCKPIT v1 panel keys plus a kind), tabs ([{id,
     label, question, panels}], COCKPIT v1's), actions, status, wireframe. A panel's kind: table (the default, as a
     COCKPIT panel), chart, stat, form, settings, markdown, mermaid. Its rows: a list, a URL, or a source object:
     {verb, args} (the runtime's rt.call), {snapshot: "a.b"} (the page's snapshot), {collection: name} (an artifact
     collection), {url}, {values}; each may carry path (where the rows sit in the answer) and sample (the wireframe's
     rows). Actions are verbs: {label, verb, args, refresh, confirm, primary}.
     opts: rt (the runtime adapter: call(verb, args)), snapshot (the snapshot object; window.HUB_SNAPSHOT otherwise),
     collection(name) (a promise of an artifact collection's rows) or collections ({name: rows}), fetch, base (the URL
     the string rows are read against), wireframe (true: every panel draws its sample rows and no action runs), tab.
     Returns a handle: el, notes, panels ({name: {el, kind, handle, rows(), refresh()}}), show(tab), refresh(name),
     ready (a promise, every panel read once).
   - hubui.page.read(spec): the document as the renderer reads it ({v, title, about, panels, tabs, actions, status,
     wireframe, notes}), with no DOM: what a check runs (lib/page-check.mjs).
   A key, a kind or a version this kit does not know is kept and noted (handle.notes), never an error: the COCKPIT
   reader's rule, so an older kit reads a newer page. Every text is written with textContent; markdown is a small
   subset drawn node by node. */
(function (root) {
  "use strict";
  var hubui = root.hubui || (root.hubui = {});
  var doc = root.document;

  var V = 1;
  var KINDS = ["table", "chart", "stat", "form", "settings", "markdown", "mermaid"];
  var TOP_KEYS = ["$schema", "v", "title", "about", "panels", "tabs", "actions", "status", "wireframe"];
  var TAB_KEYS = ["id", "label", "question", "panels"];
  // The COCKPIT v1 panel keys (brain.plugin_panels), then the page's own.
  var COCKPIT_KEYS = ["title", "rows", "read", "columns", "sorts", "filters", "id", "help"];
  var PANEL_KEYS = COCKPIT_KEYS.concat(["kind", "actions", "wide"]);
  var KIND_KEYS = {
    table: ["search", "empty", "stack"],
    chart: ["spec", "preset", "options", "label"],
    stat: [],
    form: ["schema", "ui", "value", "submit", "submitLabel"],
    settings: ["verb", "cli"],
    markdown: ["text"],
    mermaid: ["text"]
  };
  var SOURCE_KEYS = ["verb", "args", "snapshot", "collection", "url", "values", "path", "sample"];
  var ACTION_KEYS = ["label", "verb", "args", "refresh", "confirm", "primary", "id"];

  var text = hubui.text = Object.assign({
    pageLoading: "Chargement…",
    pageNoData: "Pas encore de donnée.",
    pageSample: "Exemple",
    pageWireframe: "Maquette : lignes d'exemple, aucune action ne s'exécute.",
    pageWireframeDone: "Maquette : rien n'a été lancé.",
    pageNoRuntime: "aucun canal ne lance de commande ici",
    pageNoSnapshot: "la page n'a pas d'instantané",
    pageNoCollection: "aucune collection ",
    pageNoSource: "aucune source de lignes",
    pageNotJson: "la réponse n'est pas du JSON",
    pageUnread: "Lignes illisibles : ",
    pageUnknownKind: function (k) { return "Le type « " + k + " » est inconnu de ce kit : panneau gardé, non dessiné."; },
    pageMermaid: "Diagramme (Mermaid n'est pas chargé sur cette page) :",
    pageTabs: "Onglets"
  }, hubui.text || {});

  // ---------------------------------------------------------------- small helpers (prefixed: hubui.js has its own)

  function pgObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }

  function pgNode(tag, cls, t) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (t !== undefined && t !== null) e.textContent = String(t);
    return e;
  }

  function pgLang() { return ((doc && doc.documentElement.lang) || (root.navigator && root.navigator.language) || "fr").slice(0, 2); }

  // A title or a label: a string, or {en, fr} picked by the page's language.
  function pgText(v, fallback) {
    if (pgObj(v)) return String(v[pgLang()] || v.fr || v.en || fallback || "");
    return v === undefined || v === null || v === "" ? String(fallback || "") : String(v);
  }

  function pgUnknown(o, known, where, notes) {
    if (!pgObj(o)) return;
    Object.keys(o).forEach(function (k) {
      if (known.indexOf(k) < 0) notes.push(where + ": key " + k + " unknown to this kit: kept, not used");
    });
  }

  var pgUid = 0;
  function pgId(p) { pgUid += 1; return "hp-" + p.replace(/[^a-z0-9-]+/gi, "-") + "-" + pgUid; }

  function pgDig(v, path) {
    if (!path) return v;
    String(path).split(".").forEach(function (k) { v = v === undefined || v === null ? undefined : v[k]; });
    return v;
  }

  // ---------------------------------------------------------------- reading (no DOM)

  function readSource(rows, where, notes) {
    if (rows === undefined || rows === null) return null;
    if (Array.isArray(rows)) return { values: rows, sample: rows };
    if (typeof rows === "string") return { url: rows };
    if (!pgObj(rows)) { notes.push(where + ": rows is a list, a URL or a source object: left out"); return null; }
    pgUnknown(rows, SOURCE_KEYS, where + " rows", notes);
    var src = {};
    SOURCE_KEYS.forEach(function (k) { if (rows[k] !== undefined) src[k] = rows[k]; });
    var given = ["verb", "snapshot", "collection", "url", "values"].filter(function (k) { return src[k] !== undefined; });
    if (given.length > 1) notes.push(where + ": rows names " + given.join(" and ") + ": " + given[0] + " is read");
    if (src.sample !== undefined && !Array.isArray(src.sample)) { notes.push(where + ": rows.sample is a list: left out"); delete src.sample; }
    if (!given.length && !src.sample) { notes.push(where + ": rows names no source (verb, snapshot, collection, url, values)"); }
    return src;
  }

  function readActions(list, where, notes) {
    var out = [];
    if (list === undefined) return out;
    if (!Array.isArray(list)) { notes.push(where + ": actions is a list: left out"); return out; }
    list.forEach(function (a, i) {
      if (!pgObj(a) || typeof a.verb !== "string" || !a.verb) { notes.push(where + ": action " + (i + 1) + " has no verb: left out"); return; }
      pgUnknown(a, ACTION_KEYS, where + " action " + a.verb, notes);
      out.push(a);
    });
    return out;
  }

  function readPanel(name, p, notes) {
    var where = "panel " + name;
    if (!pgObj(p)) { notes.push(where + ": a panel is a mapping: left out"); return null; }
    var kind = p.kind === undefined ? "table" : String(p.kind);
    var known = KINDS.indexOf(kind) >= 0;
    if (!known) notes.push(where + ": kind " + kind + " unknown to this kit: kept, not drawn");
    else pgUnknown(p, PANEL_KEYS.concat(KIND_KEYS[kind]), where, notes);
    if (p.read !== undefined) notes.push(where + ": read is the cockpit's reader (a Python callable): kept, not used on a page");
    if (kind === "chart" && known && !pgObj(p.spec) && typeof p.preset !== "string") notes.push(where + ": a chart has a spec (Vega-Lite) or a preset (line, bars)");
    if (kind === "chart" && typeof p.preset === "string" && ["line", "bars"].indexOf(p.preset) < 0) notes.push(where + ": preset " + p.preset + " unknown to this kit (line, bars)");
    if (kind === "form" && known && !pgObj(p.schema)) notes.push(where + ": a form has a schema (a JSON Schema object)");
    return {
      name: name,
      kind: kind,
      known: known,
      title: pgText(p.title, name),
      help: p.help === undefined ? "" : pgText(p.help),
      source: readSource(p.rows, where, notes),
      actions: readActions(p.actions, where, notes),
      wide: p.wide === true || (p.wide === undefined && (kind === "table" || kind === "chart" || kind === "settings")),
      raw: p
    };
  }

  function read(spec) {
    var notes = [];
    if (!pgObj(spec)) return { v: V, title: "", about: "", panels: [], tabs: [], actions: [], status: null, wireframe: false, notes: ["page: a hubui.page document is a mapping: nothing drawn"] };
    if (spec.v === undefined) notes.push("page: no v: read as v " + V);
    else if (spec.v !== V) notes.push("page: v " + JSON.stringify(spec.v) + ", this kit reads v " + V + ": read as v " + V);
    pgUnknown(spec, TOP_KEYS, "page", notes);
    var panels = [];
    var byName = {};
    if (spec.panels !== undefined && !pgObj(spec.panels)) notes.push("page: panels is a mapping {name: panel}: left out");
    Object.keys(pgObj(spec.panels) ? spec.panels : {}).forEach(function (name) {
      var p = readPanel(name, spec.panels[name], notes);
      if (p) { panels.push(p); byName[name] = p; }
    });
    var tabs = [];
    var shown = {};
    if (spec.tabs !== undefined && !Array.isArray(spec.tabs)) notes.push("page: tabs is a list: left out");
    (Array.isArray(spec.tabs) ? spec.tabs : []).forEach(function (t, i) {
      if (!pgObj(t)) { notes.push("page: tab " + (i + 1) + " is a mapping: left out"); return; }
      var id = typeof t.id === "string" && t.id ? t.id : "tab-" + (i + 1);
      pgUnknown(t, TAB_KEYS, "tab " + id, notes);
      var names = (Array.isArray(t.panels) ? t.panels : []).filter(function (n) {
        if (byName[n]) return true;
        notes.push("tab " + id + ": panel " + n + " is not declared: left out");
        return false;
      });
      names.forEach(function (n) { shown[n] = true; });
      tabs.push({ id: id, label: pgText(t.label, id), question: t.question === undefined ? "" : pgText(t.question), panels: names });
    });
    if (!tabs.length) {
      tabs.push({ id: "page", label: pgText(spec.title, "Page"), question: "", panels: panels.map(function (p) { return p.name; }) });
    } else {
      panels.forEach(function (p) { if (!shown[p.name]) notes.push("panel " + p.name + ": in no tab: not shown"); });
    }
    return {
      v: V,
      title: pgText(spec.title),
      about: spec.about === undefined ? "" : pgText(spec.about),
      panels: panels,
      tabs: tabs,
      actions: readActions(spec.actions, "page", notes),
      status: spec.status === undefined || spec.status === false ? null : pgObj(spec.status) ? spec.status : {},
      wireframe: spec.wireframe === true,
      notes: notes
    };
  }

  // ---------------------------------------------------------------- the rows

  function load(src, ctx) {
    if (!src) return Promise.resolve([]);
    if (ctx.wireframe) return Promise.resolve(src.sample || src.values || []);
    var got;
    if (src.values !== undefined) got = Promise.resolve(src.values);
    else if (src.verb !== undefined) {
      if (!ctx.rt || typeof ctx.rt.call !== "function") return Promise.reject(new Error(text.pageNoRuntime));
      got = Promise.resolve(ctx.rt.call(String(src.verb), pgObj(src.args) ? src.args : {})).then(function (res) {
        if (!res || res.ok === false) throw new Error((res && (res.err || res.out)) || text.pageNoRuntime);
        var out = res.out;
        if (typeof out === "string") {
          try { out = JSON.parse(out); } catch (e) { throw new Error(text.pageNotJson); }
        }
        return out;
      });
    } else if (src.snapshot !== undefined) {
      var snap = ctx.snapshot;
      if (!snap) return Promise.reject(new Error(text.pageNoSnapshot));
      got = Promise.resolve(pgDig(snap, src.snapshot));
    } else if (src.collection !== undefined) {
      var name = String(src.collection);
      if (typeof ctx.collection === "function") got = Promise.resolve(ctx.collection(name));
      else if (pgObj(ctx.collections) && ctx.collections[name] !== undefined) got = Promise.resolve(ctx.collections[name]);
      else return Promise.reject(new Error(text.pageNoCollection + name));
    } else if (src.url !== undefined) {
      if (typeof ctx.fetch !== "function") return Promise.reject(new Error(text.pageNoSource));
      var url = ctx.base ? new URL(String(src.url), ctx.base).href : String(src.url);
      got = Promise.resolve(ctx.fetch(url)).then(function (r) {
        if (!r.ok) throw new Error(url + ": " + r.status);
        return r.json();
      });
    } else if (src.sample) return Promise.reject(new Error(text.pageNoSource));
    else return Promise.resolve([]);
    return got.then(function (v) { return pgDig(v, src.path); });
  }

  function listOf(v) { return Array.isArray(v) ? v : pgObj(v) && Array.isArray(v.rows) ? v.rows : []; }

  // ---------------------------------------------------------------- markdown, a subset, node by node

  function safeHref(h) {
    h = String(h).trim();
    return /^(https?:|mailto:|#|\.{0,2}\/)/i.test(h) || /^[\w.-]+(\/[\w./-]*)?(#[\w-]*)?$/.test(h) ? h : null;
  }

  function inline(parent, s) {
    var re = /(\*\*([^*]+)\*\*|`([^`]+)`|\*([^*]+)\*|_([^_]+)_|\[([^\]]+)\]\(([^)\s]+)\))/g;
    var last = 0, m;
    while ((m = re.exec(s))) {
      if (m.index > last) parent.appendChild(doc.createTextNode(s.slice(last, m.index)));
      if (m[2] !== undefined) parent.appendChild(pgNode("strong", null, m[2]));
      else if (m[3] !== undefined) parent.appendChild(pgNode("code", null, m[3]));
      else if (m[4] !== undefined || m[5] !== undefined) parent.appendChild(pgNode("em", null, m[4] !== undefined ? m[4] : m[5]));
      else {
        var href = safeHref(m[7]);
        if (href) {
          var a = pgNode("a", null, m[6]);
          a.setAttribute("href", href);
          if (/^https?:/i.test(href)) a.setAttribute("rel", "noopener noreferrer");
          parent.appendChild(a);
        } else parent.appendChild(doc.createTextNode(m[6]));
      }
      last = re.lastIndex;
    }
    if (last < s.length) parent.appendChild(doc.createTextNode(s.slice(last)));
  }

  function markdown(box, src) {
    var lines = String(src || "").replace(/\r\n?/g, "\n").split("\n");
    var i = 0, para = [], list = null;
    function flush() {
      if (para.length) { var p = pgNode("p"); inline(p, para.join(" ")); box.appendChild(p); para = []; }
      list = null;
    }
    while (i < lines.length) {
      var line = lines[i];
      var fence = /^```/.test(line);
      var h = /^(#{1,3})\s+(.*)$/.exec(line);
      var li = /^\s*(?:[-*]|(\d+)\.)\s+(.*)$/.exec(line);
      if (fence) {
        flush();
        var code = [];
        i += 1;
        while (i < lines.length && !/^```/.test(lines[i])) { code.push(lines[i]); i += 1; }
        var pre = pgNode("pre");
        pre.appendChild(pgNode("code", null, code.join("\n")));
        box.appendChild(pre);
      } else if (h) {
        flush();
        var hd = pgNode("h" + (h[1].length + 2));
        inline(hd, h[2]);
        box.appendChild(hd);
      } else if (li) {
        if (para.length) { var keep = list; flush(); list = keep; }
        var tag = li[1] ? "ol" : "ul";
        if (!list || list.tagName.toLowerCase() !== tag) { list = pgNode(tag); box.appendChild(list); }
        var item = pgNode("li");
        inline(item, li[2]);
        list.appendChild(item);
      } else if (!line.trim()) flush();
      else { list = null; para.push(line.trim()); }
      i += 1;
    }
    flush();
  }

  // ---------------------------------------------------------------- the renderer

  hubui.page = function (el, spec, opts) {
    opts = opts || {};
    var host = typeof el === "string" ? doc.querySelector(el) : el;
    if (!host) throw new Error("hubui.page: no element " + String(el));
    var page = read(spec);
    var notes = page.notes.slice();
    var ctx = {
      rt: opts.rt || null,
      snapshot: opts.snapshot || root.HUB_SNAPSHOT || null,
      collection: opts.collection,
      collections: opts.collections,
      fetch: opts.fetch || (typeof root.fetch === "function" ? root.fetch.bind(root) : null),
      base: opts.base || (root.location && root.location.href) || "",
      wireframe: opts.wireframe === true || page.wireframe
    };
    while (host.firstChild) host.removeChild(host.firstChild);

    var box = pgNode("div", "ui-page");
    if (ctx.wireframe) box.setAttribute("data-wireframe", "true");
    var head = pgNode("header", "ui-page-head");
    if (page.title) head.appendChild(pgNode("h1", "ui-page-title", page.title));
    if (page.about) head.appendChild(pgNode("p", "ui-page-about", page.about));
    if (ctx.wireframe) head.appendChild(pgNode("p", "tag ui-page-wireframe", text.pageWireframe));
    box.appendChild(head);

    var handle = { el: box, notes: notes, panels: {}, tabs: page.tabs.map(function (t) { return t.id; }) };

    // An action: a button on hubui.act running its verb, its outcome in the bar's live region.
    function actionBar(list, where, after) {
      var bar = pgNode("div", "ui-page-actions");
      var out = pgNode("span", "ui-feedback");
      out.setAttribute("role", "status");
      list.forEach(function (a) {
        var btn = pgNode("button", a.primary ? "btn primary" : "btn", pgText(a.label, a.verb));
        btn.setAttribute("type", "button");
        bar.appendChild(btn);
        var work = function () {
          if (ctx.wireframe) return Promise.resolve("wireframe");
          if (a.confirm !== undefined && typeof root.confirm === "function" && !root.confirm(pgText(a.confirm))) return Promise.resolve("cancelled");
          if (!ctx.rt || typeof ctx.rt.call !== "function") return Promise.reject(new Error(text.pageNoRuntime));
          return Promise.resolve(ctx.rt.call(a.verb, pgObj(a.args) ? a.args : {})).then(function (res) {
            if (!res || res.ok === false) throw new Error((res && (res.err || res.out)) || a.verb);
            if (a.refresh !== false && after) return after().then(function () { return res; });
            return res;
          });
        };
        var o = {
          status: out,
          ok: function (r) { return r === "wireframe" ? text.pageWireframeDone : r === "cancelled" ? false : text.done; }
        };
        if (typeof hubui.act === "function") hubui.act(btn, work, o);
        else btn.addEventListener("click", function () { work().catch(function (e) { out.textContent = String(e && e.message || e); }); });
      });
      bar.appendChild(out);
      return bar;
    }

    if (page.actions.length) head.appendChild(actionBar(page.actions, "page", function () { return handle.refresh(); }));

    // ---- one panel
    function panelFor(p) {
      var sec = pgNode("section", "card ui-page-panel");
      sec.setAttribute("data-panel", p.name);
      sec.setAttribute("data-kind", p.kind);
      if (p.wide) sec.setAttribute("data-wide", "true");
      var hid = pgId(p.name);
      var ph = pgNode("div", "ui-page-panel-head");
      var h2 = pgNode("h2", "ui-page-panel-title", p.title);
      h2.id = hid;
      ph.appendChild(h2);
      sec.setAttribute("aria-labelledby", hid);
      var sampled = ctx.wireframe && p.source && (p.source.sample || p.source.values);
      if (sampled) ph.appendChild(pgNode("span", "tag ui-page-sample", text.pageSample));
      sec.appendChild(ph);
      if (p.help) sec.appendChild(pgNode("p", "ui-page-help", p.help));
      var body = pgNode("div", "ui-page-body");
      sec.appendChild(body);
      var raw = p.raw;
      var entry = { el: sec, kind: p.kind, handle: null, rows: function () { return rows.slice(); }, refresh: null };
      var rows = [];

      function fail(err) {
        while (body.firstChild) body.removeChild(body.firstChild);
        body.removeAttribute("aria-busy");
        body.appendChild(pgNode("p", "mute ui-page-error", text.pageUnread + (err && err.message ? err.message : String(err))));
      }

      function draw(list) {
        rows = list;
        body.removeAttribute("aria-busy");
        if (p.kind === "table") {
          if (entry.handle) { entry.handle.update(list); return; }
          while (body.firstChild) body.removeChild(body.firstChild);
          var o = {};
          ["columns", "sorts", "filters", "id", "search", "empty", "stack"].forEach(function (k) { if (raw[k] !== undefined) o[k] = raw[k]; });
          entry.handle = hubui.table(body, list, o);
          entry.handle.notes.forEach(function (n) { notes.push("panel " + p.name + ": " + n); });
        } else if (p.kind === "chart" && p.source && !list.length) {
          // Its axes alone would read as a value: « 0,000000 € ». Said instead, until rows come.
          if (entry.handle && entry.handle.destroy) entry.handle.destroy();
          entry.handle = null;
          while (body.firstChild) body.removeChild(body.firstChild);
          body.appendChild(pgNode("p", "mute ui-page-empty", text.pageNoData));
        } else if (p.kind === "chart") {
          var spec = typeof raw.preset === "string" && hubui.specs && hubui.specs[raw.preset]
            ? hubui.specs[raw.preset](list, pgObj(raw.options) ? raw.options : {})
            : Object.assign({}, raw.spec || {});
          if (!raw.preset && p.source) spec.data = Object.assign({}, spec.data || {}, { values: list });
          if (entry.handle && entry.handle.update && p.source && !raw.preset) return entry.handle.update(list).catch(function () { return undefined; });
          if (entry.handle && entry.handle.destroy) entry.handle.destroy();
          var o2 = { label: pgText(raw.label, p.title) };
          if (Array.isArray(raw.columns)) o2.columns = raw.columns;
          var drawn = hubui.chart(body, spec, o2);
          entry.handle = null;
          return drawn.then(function (h) { entry.handle = h; }, function () { return undefined; });
        } else if (p.kind === "stat") {
          while (body.firstChild) body.removeChild(body.firstChild);
          var grid = pgNode("div", "ui-page-stats");
          body.appendChild(grid);
          list.forEach(function (r) { if (pgObj(r)) hubui.stat(grid, Object.assign({}, r, { label: pgText(r.label) })); });
        } else if (p.kind === "settings") {
          if (entry.handle) { entry.handle.update(list); return; }
          while (body.firstChild) body.removeChild(body.firstChild);
          var verb = typeof raw.verb === "string" ? raw.verb : null;
          var run = verb && !ctx.wireframe && ctx.rt ? function (change) {
            return ctx.rt.call(verb, { key: change.key, value: change.value, unset: !!change.unset, apply: !!change.apply });
          } : null;
          entry.handle = hubui.settings(body, list, {
            cli: raw.cli === "brain" ? "brain" : "hub",
            plan: run,
            apply: run,
            read: function () { return load(p.source, ctx).then(listOf); }
          });
          entry.handle.notes && entry.handle.notes.forEach(function (n) { notes.push("panel " + p.name + ": " + n); });
        }
      }

      function refresh() {
        // A chart whose spec carries its data has no rows to read; another kind with no rows draws an empty list.
        if (!p.source) return Promise.resolve(draw([])).catch(fail);
        if (!entry.handle) {
          body.setAttribute("aria-busy", "true");
          if (!body.firstChild) body.appendChild(pgNode("p", "mute ui-page-loading", text.pageLoading));
        }
        return load(p.source, ctx).then(function (v) { return draw(listOf(v)); }).catch(fail);
      }
      entry.refresh = refresh;

      var first;
      if (!p.known) {
        body.appendChild(pgNode("p", "mute ui-page-unknown", text.pageUnknownKind(p.kind)));
        first = Promise.resolve();
      } else if (p.kind === "markdown") {
        markdown(body, pgText(raw.text));
        first = Promise.resolve();
      } else if (p.kind === "mermaid") {
        var src = pgText(raw.text);
        var mm = root.mermaid;
        var showSource = function () {
          while (body.firstChild) body.removeChild(body.firstChild);
          body.appendChild(pgNode("p", "mute ui-page-help", text.pageMermaid));
          var pre = pgNode("pre", "ui-page-mermaid-source");
          pre.appendChild(pgNode("code", null, src));
          body.appendChild(pre);
        };
        if (mm && typeof mm.render === "function" && typeof root.DOMParser === "function") {
          // Mermaid's own SVG (securityLevel strict, its default), parsed as SVG, never as HTML.
          first = Promise.resolve(mm.render(pgId(p.name + "-svg"), src)).then(function (r) {
            var svg = new root.DOMParser().parseFromString(r && r.svg ? r.svg : String(r), "image/svg+xml").documentElement;
            if (!svg || svg.nodeName.toLowerCase() !== "svg") throw new Error("mermaid");
            var fig = pgNode("figure", "fig ui-page-mermaid");
            fig.setAttribute("role", "img");
            fig.setAttribute("aria-label", p.title);
            fig.appendChild(doc.importNode(svg, true));
            body.appendChild(fig);
          }).catch(showSource);
        } else { showSource(); first = Promise.resolve(); }
      } else if (p.kind === "form") {
        var fstatus = pgNode("p", "ui-feedback ui-page-form-status");
        fstatus.setAttribute("role", "status");
        var submit = pgObj(raw.submit) && typeof raw.submit.verb === "string" ? raw.submit : null;
        var fopts = { id: pgId(p.name), submitLabel: raw.submitLabel !== undefined ? pgText(raw.submitLabel) : undefined };
        if (pgObj(raw.value)) fopts.value = raw.value;
        fopts.submit = function (data) {
          var btn = entry.handle && entry.handle.el.querySelector("button.primary");
          var work = function () {
            if (ctx.wireframe) return Promise.resolve("wireframe");
            if (!submit) return Promise.resolve(data);
            if (!ctx.rt || typeof ctx.rt.call !== "function") return Promise.reject(new Error(text.pageNoRuntime));
            return Promise.resolve(ctx.rt.call(submit.verb, Object.assign({}, pgObj(submit.args) ? submit.args : {}, data))).then(function (res) {
              if (!res || res.ok === false) throw new Error((res && (res.err || res.out)) || submit.verb);
              return res;
            });
          };
          var o3 = { status: fstatus, ok: function (r) { return r === "wireframe" ? text.pageWireframeDone : text.done; } };
          return btn && typeof hubui.busy === "function" ? hubui.busy(btn, work, o3).catch(function () { return false; }) : work();
        };
        entry.handle = hubui.form(body, raw.schema || { type: "object", properties: {} }, pgObj(raw.ui) ? raw.ui : null, fopts);
        body.appendChild(fstatus);
        entry.handle.notes.forEach(function (n) { notes.push("panel " + p.name + ": " + n); });
        first = Promise.resolve();
      } else first = refresh();

      if (p.actions.length) sec.appendChild(actionBar(p.actions, p.name, refresh));
      entry.ready = first;
      handle.panels[p.name] = entry;
      return sec;
    }

    // ---- the tabs: native buttons (role=tab, arrow keys), one tabpanel each
    var tabButtons = [];
    var tabPanels = [];
    var list = null;
    if (page.tabs.length > 1) {
      list = pgNode("div", "tabs ui-page-tabs");
      list.setAttribute("role", "tablist");
      list.setAttribute("aria-label", page.title || text.pageTabs);
      box.appendChild(list);
    }
    var panelsByName = {};
    page.panels.forEach(function (p) { panelsByName[p.name] = p; });
    page.tabs.forEach(function (t, i) {
      var tp = pgNode("section", "ui-page-tab");
      var tid = pgId("tab-" + t.id);
      tp.id = tid + "-panel";
      tp.setAttribute("data-tab", t.id);
      if (list) {
        var b = pgNode("button", null, t.label);
        b.setAttribute("type", "button");
        b.setAttribute("role", "tab");
        b.id = tid;
        b.setAttribute("aria-controls", tp.id);
        b.setAttribute("data-tab", t.id);
        b.addEventListener("click", function () { show(t.id, true); });
        b.addEventListener("keydown", function (ev) {
          var step = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
          var to = ev.key === "Home" ? 0 : ev.key === "End" ? page.tabs.length - 1 : step ? (i + step + page.tabs.length) % page.tabs.length : -1;
          if (to < 0) return;
          if (ev.preventDefault) ev.preventDefault();
          show(page.tabs[to].id, true);
          if (tabButtons[to].focus) tabButtons[to].focus();
        });
        list.appendChild(b);
        tabButtons.push(b);
        tp.setAttribute("role", "tabpanel");
        tp.setAttribute("aria-labelledby", tid);
      }
      if (t.question) tp.appendChild(pgNode("p", "ui-page-question", t.question));
      var grid = pgNode("div", "ui-page-grid");
      t.panels.forEach(function (n) { grid.appendChild(panelFor(panelsByName[n])); });
      tp.appendChild(grid);
      box.appendChild(tp);
      tabPanels.push(tp);
    });

    function show(id, moved) {
      var at = page.tabs.map(function (t) { return t.id; }).indexOf(id);
      if (at < 0) at = 0;
      tabPanels.forEach(function (tp, i) {
        tp.hidden = i !== at;
        if (tabButtons[i]) {
          tabButtons[i].setAttribute("aria-selected", i === at ? "true" : "false");
          tabButtons[i].setAttribute("tabindex", i === at ? "0" : "-1");
        }
      });
      if (moved && typeof hubui.enter === "function" && tabPanels[at]) hubui.enter(tabPanels[at]);
      handle.tab = page.tabs[at] ? page.tabs[at].id : null;
      return handle.tab;
    }
    handle.show = function (id) { return show(id, true); };
    show(opts.tab || (page.tabs[0] && page.tabs[0].id), false);

    host.appendChild(box);
    if (typeof hubui.enter === "function") {
      box.querySelectorAll(".ui-page-panel").forEach(function (sec) { hubui.enter(sec); });
    }
    if (page.status) {
      if (hubui.status && typeof hubui.status.mount === "function") handle.status = hubui.status.mount(page.status);
      else notes.push("page: status asks for the chip, and ui/status.js is not loaded");
    }

    handle.refresh = function (name) {
      var names = name ? [name] : Object.keys(handle.panels);
      return Promise.all(names.map(function (n) { return handle.panels[n] && handle.panels[n].refresh ? handle.panels[n].refresh() : undefined; })).then(function () { return handle; });
    };
    handle.ready = Promise.all(Object.keys(handle.panels).map(function (n) { return handle.panels[n].ready; })).then(function () { return handle; });
    return handle;
  };

  hubui.page.version = V;
  hubui.page.kinds = KINDS.slice();
  hubui.page.read = read;
})(typeof globalThis !== "undefined" ? globalThis : this);
