/* The hub kit's tables, settings and forms (ADR-078), out of hubui.js
   since kit 0.34.0: a page that does not use them does not load them. A classic script,
   no build step: load tokens.css, base.css and hubui.js first, then <script src="/ui/hubui-forms.js"></script>; it adds
   its renderers to the same globalThis.hubui. page.js (hubui.page) draws its table, form and settings panels with them.

   - hubui.table(el, rows, opts): a table with the COCKPIT v1 panel keys (columns, sorts, filters, id, help), a search,
     numbers right-aligned, stacked on a phone (ADR-078).
   - hubui.settings(el, list, opts): the settings list of hub.ps1 config -Json and brain config list --json; a change
     shows its command, the plan, then the write, then the list read again; owner-only read-only, masked kept masked.
   - hubui.form(el, schema, ui, opts): a form from a JSON Schema subset and an optional UI schema; hubui.form.check.
   Every label is written with textContent. */
(function (root) {
  "use strict";
  var hubui = root.hubui || (root.hubui = {});
  var doc = root.document;
  hubui.text = hubui.text || {};

  // ---------------------------------------------------------------- small helpers (the same as hubui.js's)

  function node(tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }

  function target(el) {
    var t = typeof el === "string" ? doc.querySelector(el) : el;
    if (!t) throw new Error("hubui: no element " + String(el));
    return t;
  }

  function lang() {
    return (doc && doc.documentElement.lang) || (root.navigator && root.navigator.language) || "fr";
  }

  // hubui.js's number for people (hubui.format), read when a number is written.
  function fmt(n, o) { return hubui.format(n, o); }

  function isObj(v) { return v && typeof v === "object" && !Array.isArray(v); }

  // ================================================================ tables, settings, forms (ADR-078)

  Object.assign(hubui.text, Object.assign({
    all: "tous",
    search: "Rechercher",
    sortBy: "Trier par",
    rows: function (n, of) { return (n === of ? n : n + " sur " + of) + (of > 1 ? " lignes" : " ligne"); },
    empty: "Aucune ligne.",
    byDefault: "par défaut",
    unsetValue: "non réglé",
    yes: "oui",
    no: "non",
    setIn: "réglé",
    defaultValue: "valeur par défaut",
    ownerOnly: "réservé au propriétaire : il change par une PR revue, jamais d'ici",
    masked: "masqué : sa valeur ne s'affiche pas ici",
    readOnly: "lecture seule ici",
    plan: "Voir le plan",
    apply: "Appliquer",
    undo: "Annuler",
    step1: "Étape 1 : le plan montre le changement sans rien écrire.",
    step2: "Étape 2 : si le plan te convient, applique-le.",
    planning: "Plan en cours…",
    writing: "Écriture…",
    copied: "Commande copiée : colle-la",
    inTerminal: "dans un terminal",
    copiedNext: " Si le plan te convient, « Appliquer » copie la même, qui écrit.",
    runIt: "À lancer",
    refused: "Refusé",
    nothingWritten: " : rien n'a été écrit.",
    written: " : écrit.",
    rereadFailed: "Écrit, mais la relecture a échoué : ",
    submit: "Enregistrer",
    required: "Obligatoire.",
    integer: "Un nombre entier.",
    number: "Un nombre.",
    atLeast: "Au moins ",
    atMost: "Au plus ",
    maxChars: function (n) { return n + " caractères au plus."; },
    oneOf: "Une des valeurs proposées.",
    date: "Une date (AAAA-MM-JJ).",
    pattern: "Ce n'est pas la forme attendue.",
    json: "Du JSON valide.",
    choose: "—"
  }, hubui.text));

  // A note when an option or a key this kit does not know is given: kept, never an error (the COCKPIT rule).
  function noteUnknown(o, known, where, notes) {
    if (!isObj(o)) return;
    Object.keys(o).forEach(function (k) {
      if (known.indexOf(k) < 0) notes.push(where + ": key " + k + " unknown to this kit: kept, not used");
    });
  }

  // A title or a label: a string, or {en, fr} picked by the page's language.
  function textOf(v, fallback) {
    if (isObj(v)) {
      var l = lang().slice(0, 2);
      return String(v[l] || v.fr || v.en || fallback || "");
    }
    return v === undefined || v === null || v === "" ? String(fallback || "") : String(v);
  }

  // Text for matching: lower case, no accents.
  function fold(s) {
    s = String(s === undefined || s === null ? "" : s).toLowerCase();
    return s.normalize ? s.normalize("NFD").replace(/[\u0300-\u036f]/g, "") : s;
  }

  var uid = 0;
  function nextId(p) { uid += 1; return (p || "ui") + "-" + uid; }

  function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); }

  function option(value, text, selected) {
    var o = node("option", null, text);
    o.value = value;
    if (selected) o.selected = true;
    return o;
  }

  // ---------------------------------------------------------------- hubui.table

  // A table with the COCKPIT v1 panel keys (the brain's plugin_panels), so a panel a project declares for the TUI
  // renders on a page unchanged: columns ([{key, title}] or keys), sorts (column keys, the default first), filters
  // ({field: [values]}, "all" first), id (the field that names a row), help, title. The page's own: search (a search
  // box), empty (the text of an empty table), stack (false: no stacking on a phone), select(row, tr) (rows a click
  // or Enter picks). A column may add num (right-aligned), unit, digits, format(v, row) (text) or render(td, v, row)
  // (its own nodes). Rows: a list of objects, or {rows: [...]}. Numbers right-aligned in full with tabular figures,
  // units kept on the number's line, the cells stacked under their titles on a phone, a scroll for a wide numeric
  // table. A key this kit does not know is kept and noted (handle.notes), never an error.
  var TABLE_KEYS = ["columns", "sorts", "filters", "id", "help", "title", "rows", "read", "search", "empty", "stack", "select", "label"];
  var COLUMN_KEYS = ["key", "title", "num", "unit", "digits", "format", "render"];

  function columnsOf(given, rows, notes) {
    var out = [];
    (Array.isArray(given) ? given : []).forEach(function (c) {
      if (typeof c === "string") out.push({ key: c, title: c });
      else if (isObj(c) && typeof c.key === "string") {
        noteUnknown(c, COLUMN_KEYS, "column " + c.key, notes);
        out.push(Object.assign({}, c, { title: textOf(c.title, c.key) }));
      } else notes.push("a column is a key or {key, title}: left out");
    });
    if (!out.length) {
      var seen = {};
      rows.slice(0, 50).forEach(function (r) {
        if (isObj(r)) Object.keys(r).forEach(function (k) { if (!seen[k] && k.charAt(0) !== "_") { seen[k] = true; out.push({ key: k, title: k }); } });
      });
    }
    out.forEach(function (c) {
      if (c.num === undefined) {
        var vals = rows.filter(function (r) { return isObj(r) && r[c.key] !== undefined && r[c.key] !== null && r[c.key] !== ""; });
        c.num = vals.length > 0 && vals.every(function (r) { return typeof r[c.key] === "number"; });
      }
    });
    return out;
  }

  function cellText(c, v, row) {
    if (c.format) return String(c.format(v, row));
    if (v === undefined || v === null) return "";
    if (typeof v === "number") return fmt(v, { compact: false, digits: c.digits });
    if (typeof v === "boolean") return v ? hubui.text.yes : hubui.text.no;
    if (Array.isArray(v)) return v.map(String).join(", ");
    if (isObj(v)) return JSON.stringify(v);
    return String(v);
  }

  function compare(a, b) {
    var ea = a === undefined || a === null || a === "", eb = b === undefined || b === null || b === "";
    if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1; // empty last, whatever the direction
    if (typeof a === "number" && typeof b === "number") return a - b;
    return String(a).localeCompare(String(b), lang(), { numeric: true, sensitivity: "base" });
  }

  hubui.table = function (el, rows, opts) {
    opts = opts || {};
    var host = target(el);
    var notes = [];
    noteUnknown(opts, TABLE_KEYS, "table", notes);
    var all = Array.isArray(rows) ? rows.slice() : isObj(rows) && Array.isArray(rows.rows) ? rows.rows.slice() : [];
    var cols = columnsOf(opts.columns, all, notes);
    var keys = cols.map(function (c) { return c.key; });
    var sorts = (Array.isArray(opts.sorts) ? opts.sorts : []).filter(function (s) {
      if (keys.indexOf(s) < 0) { notes.push("sort " + s + " is not a column: left out"); return false; }
      return true;
    });
    if (!sorts.length && keys.length) sorts = [keys[0]];
    var state = { sort: sorts[0], dir: 1, filters: {}, query: "" };
    var idField = typeof opts.id === "string" && opts.id ? opts.id : "id";

    clear(host);
    var box = node("div", "ui-table");
    var title = opts.title !== undefined ? textOf(opts.title) : "";
    if (opts.help) box.appendChild(node("p", "ui-table-help", textOf(opts.help)));
    var tools = node("div", "ui-table-tools");
    var searchBox = null;
    if (opts.search) {
      searchBox = node("input", "ui-table-search");
      searchBox.type = "search";
      searchBox.placeholder = hubui.text.search;
      searchBox.setAttribute("aria-label", hubui.text.search + (title ? " : " + title : ""));
      searchBox.addEventListener("input", function () { state.query = searchBox.value; draw(); });
      tools.appendChild(searchBox);
    }
    var filterBoxes = {};
    if (isObj(opts.filters)) {
      Object.keys(opts.filters).forEach(function (f) {
        var vals = Array.isArray(opts.filters[f]) ? opts.filters[f].map(String) : [];
        vals = vals.filter(function (v, i) { return v !== "all" && vals.indexOf(v) === i; });
        var col = cols.filter(function (c) { return c.key === f; })[0];
        var lab = node("label", "ui-table-filter");
        lab.appendChild(node("span", null, col ? col.title : f));
        var sel = node("select");
        sel.appendChild(option("all", hubui.text.all, true));
        vals.forEach(function (v) { sel.appendChild(option(v, v)); });
        sel.addEventListener("change", function () { state.filters[f] = sel.value; draw(); });
        lab.appendChild(sel);
        tools.appendChild(lab);
        filterBoxes[f] = sel;
        state.filters[f] = "all";
      });
    }
    var count = node("p", "ui-table-count");
    count.setAttribute("aria-live", "polite");
    tools.appendChild(count);
    box.appendChild(tools);

    var numeric = cols.filter(function (c) { return c.num; }).length;
    var wrap = node("div", "scroll");
    var table = node("table", "tbl" + (opts.stack === false || numeric > 3 ? "" : " stack"));
    if (title) table.appendChild(node("caption", "ui-table-caption", title));
    var head = node("thead");
    var hr = node("tr");
    var ths = {};
    cols.forEach(function (c) {
      var th = node("th", c.num ? "num" : null);
      th.scope = "col";
      if (sorts.indexOf(c.key) >= 0) {
        var b = node("button", "ui-table-sort", c.title);
        b.type = "button";
        b.addEventListener("click", function () {
          if (state.sort === c.key) state.dir = -state.dir; else { state.sort = c.key; state.dir = 1; }
          draw();
        });
        th.appendChild(b);
      } else th.textContent = c.title;
      ths[c.key] = th;
      hr.appendChild(th);
    });
    head.appendChild(hr);
    table.appendChild(head);
    var body = node("tbody");
    table.appendChild(body);
    wrap.appendChild(table);
    box.appendChild(wrap);
    host.appendChild(box);

    var shown = [];
    function visible() {
      var words_ = fold(state.query).split(/\s+/).filter(Boolean);
      var out = all.filter(function (r) {
        if (!isObj(r)) return false;
        for (var f in state.filters) {
          if (state.filters[f] !== "all" && String(r[f] === undefined || r[f] === null ? "" : r[f]) !== state.filters[f]) return false;
        }
        if (!words_.length) return true;
        var text = fold(cols.map(function (c) { return cellText(c, r[c.key], r); }).join(" "));
        return words_.every(function (w) { return text.indexOf(w) >= 0; });
      });
      if (state.sort) {
        var k = state.sort, d = state.dir;
        out = out.map(function (r, i) { return { r: r, i: i }; }).sort(function (a, b) {
          var c = compare(a.r[k], b.r[k]);
          var ea = a.r[k] === undefined || a.r[k] === null || a.r[k] === "", eb = b.r[k] === undefined || b.r[k] === null || b.r[k] === "";
          return (ea || eb ? c : c * d) || a.i - b.i;
        }).map(function (x) { return x.r; });
      }
      return out;
    }

    function draw() {
      shown = visible();
      cols.forEach(function (c) {
        var th = ths[c.key];
        if (c.key === state.sort) th.setAttribute("aria-sort", state.dir > 0 ? "ascending" : "descending");
        else th.removeAttribute("aria-sort");
      });
      clear(body);
      if (!shown.length) {
        var tr0 = node("tr", "ui-table-empty");
        var td0 = node("td", null, opts.empty || hubui.text.empty);
        td0.colSpan = cols.length || 1;
        tr0.appendChild(td0);
        body.appendChild(tr0);
      }
      shown.forEach(function (r) {
        var tr = node("tr");
        if (r[idField] !== undefined && r[idField] !== null) tr.setAttribute("data-id", String(r[idField]));
        cols.forEach(function (c) {
          var v = r[c.key];
          var td = node("td", c.num ? "num" : null);
          td.setAttribute("data-label", c.title);
          if (c.render) c.render(td, v, r);
          else {
            td.textContent = cellText(c, v, r);
            if (c.unit && v !== undefined && v !== null && v !== "") td.appendChild(node("span", "ui-table-unit", " " + c.unit));
          }
          tr.appendChild(td);
        });
        if (typeof opts.select === "function") {
          tr.className = "ui-table-pick";
          tr.tabIndex = 0;
          tr.addEventListener("click", function () { opts.select(r, tr); });
          tr.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault && e.preventDefault(); opts.select(r, tr); } });
        }
        body.appendChild(tr);
      });
      count.textContent = hubui.text.rows(shown.length, all.length);
    }
    draw();

    return {
      el: box,
      table: table,
      notes: notes,
      columns: cols,
      rows: function () { return shown.slice(); },
      update: function (next) {
        all = Array.isArray(next) ? next.slice() : isObj(next) && Array.isArray(next.rows) ? next.rows.slice() : [];
        draw();
      },
      sortBy: function (key, dir) { state.sort = key; state.dir = dir === "descending" || dir < 0 ? -1 : 1; draw(); },
      filter: function (field, value) {
        state.filters[field] = value === undefined || value === null ? "all" : String(value);
        if (filterBoxes[field]) filterBoxes[field].value = state.filters[field];
        draw();
      },
      search: function (text) { state.query = String(text || ""); if (searchBox) searchBox.value = state.query; draw(); }
    };
  };

  // ---------------------------------------------------------------- hubui.settings

  // Quoted for PowerShell when it needs it: a bare word, else single quotes with ' doubled.
  function psq(v) { return /^[\w.:\\\/-]+$/.test(v) ? v : "'" + String(v).split("'").join("''") + "'"; }

  // The commands a change shows: hub.ps1 config (ADR-007) and brain config (the brain's settings contract).
  var COMMANDS = {
    hub: function (c) { return ".\\hub.ps1 config " + c.key + (c.unset ? " -Unset" : " " + psq(c.value)) + (c.apply ? " -Apply" : ""); },
    brain: function (c) { return "brain config " + (c.unset ? "unset " + c.key : "set " + c.key + " " + psq(c.value)) + (c.apply ? " --apply" : ""); }
  };

  function settingRows(list) {
    if (Array.isArray(list)) return list;
    if (isObj(list) && Array.isArray(list.settings)) return list.settings;
    if (isObj(list) && Array.isArray(list.keys)) return list.keys;
    return [];
  }

  var MASK = "<masked>";
  function isMasked(s) { return s.masked === true || s.value === MASK; }
  function lockOf(s) {
    if (s.owner_only) return "owner";
    if (isMasked(s)) return "masked";
    if (s.settable === false || s.kind === "list" || s.kind === "object") return "read";
    return null;
  }

  // The settings list of `hub.ps1 config -Json` and `brain config list --json`, one shape: {key, value, default,
  // source, kind, allowed, about | purpose} (and the brain's masked, owner_only, settable). A change shows its command;
  // plan runs it, then apply runs it with the write flag and read() gives the list again. Owner-only keys are shown
  // read-only, masked keys stay masked (the value is never shown, never put in a command). opts: plan(change),
  // apply(change) (each a promise of {ok, out, err, code, refused, unavailable}; null or none: the command is copied
  // for a terminal), read() (a promise of the list), cli ("hub" or "brain") or command(change), group(row) ({id,
  // title, about}), heading(h, group), label(row) ({name, about}), valueText(v, row), defaultText(row),
  // sourceText(row), validate(row, value) (a message or null), applied(row, list), copyHint. A change is {key, value,
  // unset, apply, command, row}. Returns a handle: el, update(list), rows().
  var SETTINGS_KEYS = ["plan", "apply", "read", "cli", "command", "group", "heading", "label", "valueText", "defaultText", "sourceText", "validate", "applied", "copyHint"];

  hubui.settings = function (el, list, opts) {
    opts = opts || {};
    var host = target(el);
    var notes = [];
    noteUnknown(opts, SETTINGS_KEYS, "settings", notes);
    var rows = settingRows(list);
    var commandOf = typeof opts.command === "function" ? opts.command : COMMANDS[opts.cli] || COMMANDS.hub;
    var label = function (s) {
      var l = opts.label ? opts.label(s) || {} : {};
      return { name: l.name || s.key, about: l.about !== undefined ? l.about : s.about || s.purpose || "" };
    };
    var valueText = function (v, s) { return opts.valueText ? String(opts.valueText(v, s)) : typeof v === "boolean" ? (v ? hubui.text.yes : hubui.text.no) : String(v); };
    var defaultText = function (s) {
      if (opts.defaultText) return String(opts.defaultText(s) || "");
      return s.default === undefined || s.default === null ? "" : valueText(s.default, s);
    };
    var sourceText = function (s) {
      if (opts.sourceText) return String(opts.sourceText(s) || "");
      if (s.source === "default" || s.source === undefined) {
        var d = defaultText(s);
        return hubui.text.defaultValue + (d ? " : " + d : "");
      }
      return hubui.text.setIn + " (" + s.source + ")";
    };
    var root_ = node("div", "ui-settings");
    clear(host);
    host.appendChild(root_);

    function current(s) { return s.value === undefined || s.value === null ? "" : String(s.value); }

    function control(s, name) {
      var lock = lockOf(s);
      var cur = current(s);
      var c;
      if (lock) {
        c = node("output", "ui-setting-fixed", lock === "masked" ? MASK : s.value === null || s.value === undefined ? defaultText(s) || hubui.text.unsetValue : isObj(s.value) || Array.isArray(s.value) ? cellText({}, s.value) : valueText(s.value, s));
      } else if (s.kind === "enum" || s.kind === "bool") {
        c = node("select");
        var d = defaultText(s);
        c.appendChild(option("", hubui.text.byDefault + (d ? " : " + d : ""), cur === ""));
        var allowed = s.kind === "bool" ? [true, false] : Array.isArray(s.allowed) ? s.allowed : [];
        allowed.forEach(function (v) { c.appendChild(option(String(v), valueText(v, s), cur === String(v))); });
      } else {
        c = node("input");
        if (s.kind === "int" || s.kind === "number") {
          c.type = "number";
          c.step = s.kind === "int" ? "1" : "any";
          c.inputMode = s.kind === "int" ? "numeric" : "decimal";
        } else {
          c.type = "text";
          c.spellcheck = false;
        }
        c.value = cur;
        var dd = defaultText(s);
        c.placeholder = dd ? hubui.text.byDefault + " : " + dd : hubui.text.unsetValue;
      }
      c.setAttribute("data-key", s.key);
      c.setAttribute("aria-label", name);
      return c;
    }

    function check(s, v) {
      if (v === "") return null;
      if (s.kind === "int" && !/^-?\d+$/.test(v)) return hubui.text.integer;
      if (s.kind === "number" && !isFinite(Number(v))) return hubui.text.number;
      if (s.kind === "enum" && Array.isArray(s.allowed) && s.allowed.map(String).indexOf(v) < 0) return hubui.text.oneOf;
      if (s.kind === "bool" && v !== "true" && v !== "false") return hubui.text.oneOf;
      return opts.validate ? opts.validate(s, v) || null : null;
    }

    function rowFor(s) {
      var l = label(s);
      var lock = lockOf(s);
      var row = node("div", "ui-setting");
      row.setAttribute("data-key", s.key);
      if (lock) row.setAttribute("data-lock", lock);
      var k = node("div", "ui-setting-key");
      k.appendChild(node("b", null, l.name));
      k.appendChild(node("code", null, s.key));
      if (l.about) k.appendChild(node("small", null, l.about));
      row.appendChild(k);
      var val = node("div", "ui-setting-value");
      var c = control(s, l.name);
      val.appendChild(c);
      var src = node("span", "ui-setting-src", lock === "owner" ? hubui.text.ownerOnly : lock === "masked" ? hubui.text.masked : lock === "read" ? hubui.text.readOnly : sourceText(s));
      val.appendChild(src);
      row.appendChild(val);
      var act = node("div", "ui-setting-act");
      act.hidden = true;
      row.appendChild(act);
      if (!lock) {
        var edit = function () { onEdit(s, c, act); };
        c.addEventListener("input", edit);
        c.addEventListener("change", edit);
      }
      return row;
    }

    function message(act, text, tone) {
      var m = act.querySelector(".ui-setting-msg");
      if (!m) return;
      m.textContent = text;
      if (tone) m.setAttribute("data-tone", tone); else m.removeAttribute("data-tone");
    }

    function onEdit(s, c, act) {
      var v = String(c.value).trim();
      clear(act);
      if (v === current(s)) { act.hidden = true; return; }
      act.hidden = false;
      var bad = check(s, v);
      if (bad) {
        c.setAttribute("aria-invalid", "true");
        var m = node("div", "ui-setting-msg", bad);
        m.setAttribute("data-tone", "bad");
        act.appendChild(m);
        return;
      }
      c.setAttribute("aria-invalid", "false");
      var change = { key: s.key, value: v, unset: v === "", apply: false, row: s };
      change.command = commandOf(change);
      var line = node("div", "ui-setting-line");
      line.appendChild(node("code", "ui-setting-cmd", change.command));
      var bPlan = node("button", "btn primary", hubui.text.plan);
      var bApply = node("button", "btn ui-setting-apply", hubui.text.apply);
      var bUndo = node("button", "btn", hubui.text.undo);
      [bPlan, bApply, bUndo].forEach(function (b) { b.type = "button"; line.appendChild(b); });
      bApply.disabled = true;
      act.appendChild(line);
      act.appendChild(node("div", "ui-setting-msg", hubui.text.step1));
      var out = node("pre", "ui-setting-out");
      out.hidden = true;
      act.appendChild(out);
      bUndo.addEventListener("click", function () { c.value = current(s); c.setAttribute("aria-invalid", "false"); clear(act); act.hidden = true; });
      bPlan.addEventListener("click", function () { run(false); });
      bApply.addEventListener("click", function () { run(true); });

      function run(apply) {
        var ch = Object.assign({}, change, { apply: apply });
        ch.command = commandOf(ch);
        var fn = apply ? opts.apply : opts.plan;
        var p = fn ? fn(ch) : null;
        if (!p) { copy(ch, apply); return; }
        [bPlan, bApply, bUndo].forEach(function (b) { b.disabled = true; });
        message(act, apply ? hubui.text.writing : hubui.text.planning);
        return Promise.resolve(p).then(function (r) {
          r = r || {};
          out.hidden = false;
          out.textContent = ("> " + ch.command + "\n" + (r.out || "") + (r.err || "")).trim();
          bPlan.disabled = false; bUndo.disabled = false;
          if (!r.ok) {
            bApply.disabled = true;
            message(act, (r.refused ? hubui.text.refused + " (" + r.refused + ")" : r.unavailable && r.err ? String(r.err) : hubui.text.refused + (r.code !== undefined ? " (code " + r.code + ")" : "")) + hubui.text.nothingWritten, "bad");
            return;
          }
          if (!apply) { bApply.disabled = false; message(act, hubui.text.step2); return; }
          if (!opts.read) { message(act, s.key + hubui.text.written, "ok"); return; }
          return Promise.resolve(opts.read()).then(function (next) {
            rows = settingRows(next);
            draw();
            if (opts.applied) opts.applied(s, next);
          }, function (e) {
            message(act, hubui.text.rereadFailed + (e && e.message ? e.message : String(e)), "bad");
          });
        }, function (e) {
          [bPlan, bUndo].forEach(function (b) { b.disabled = false; });
          bApply.disabled = true;
          message(act, (e && e.message ? e.message : String(e)) + hubui.text.nothingWritten, "bad");
        });
      }

      function copy(ch, apply) {
        var hint = " " + (opts.copyHint || hubui.text.inTerminal);
        var done = function () { message(act, hubui.text.copied + hint + "." + (apply ? "" : hubui.text.copiedNext)); bApply.disabled = false; };
        var failed = function () { message(act, hubui.text.runIt + hint + " : " + ch.command); bApply.disabled = false; };
        var clip = root.navigator && root.navigator.clipboard;
        if (clip && clip.writeText) return clip.writeText(ch.command).then(done, failed);
        failed();
      }
    }

    function draw() {
      clear(root_);
      var groups = [], byId = {};
      rows.forEach(function (s) {
        if (!isObj(s) || typeof s.key !== "string") return;
        var g = opts.group ? opts.group(s) || {} : {};
        var id = g.id === undefined ? "" : String(g.id);
        if (!byId[id]) { byId[id] = { group: g, rows: [] }; groups.push(byId[id]); }
        byId[id].rows.push(s);
      });
      groups.forEach(function (g) {
        var sec = node("section", "ui-settings-group");
        if (g.group.title) {
          var h = node("h2", null, g.group.title);
          if (opts.heading) opts.heading(h, g.group);
          sec.appendChild(h);
          if (g.group.about) sec.appendChild(node("p", "ui-settings-about", g.group.about));
        }
        g.rows.forEach(function (s) { sec.appendChild(rowFor(s)); });
        root_.appendChild(sec);
      });
    }
    draw();

    return {
      el: root_,
      notes: notes,
      rows: function () { return rows.slice(); },
      update: function (next) { rows = settingRows(next); draw(); }
    };
  };
  hubui.settings.commands = COMMANDS;

  // ---------------------------------------------------------------- hubui.form

  // A JSON Schema subset, flat: an object's properties of type string (format date, time, email, uri), number,
  // integer, boolean, or with an enum; required, minimum, maximum, maxLength, title, description, default. A deeper
  // property (an object, an array) becomes a JSON text field and is noted. hubui.form.check(schema, data) is the
  // validation alone: {valid, errors: {key: message}}.
  var SCHEMA_KEYS = ["type", "title", "description", "default", "enum", "format", "minimum", "maximum", "maxLength", "pattern", "examples", "$comment", "readOnly"];

  // A schema's pattern as a RegExp (unicode, as JSON Schema reads it), or null when it does not compile.
  function patternOf(p) {
    if (typeof p.pattern !== "string") return null;
    try { return new RegExp(p.pattern, "u"); } catch (e) { return null; }
  }

  function fieldKind(p) {
    if (!isObj(p)) return "json";
    if (Array.isArray(p.enum)) return "enum";
    var t = Array.isArray(p.type) ? p.type.filter(function (x) { return x !== "null"; })[0] : p.type;
    if (t === "boolean") return "bool";
    if (t === "integer") return "int";
    if (t === "number") return "number";
    if (t === "string" || t === undefined) return "string";
    return "json";
  }

  function checkValue(p, v, required) {
    var T = hubui.text;
    var empty = v === undefined || v === null || v === "";
    if (empty) return required ? T.required : null;
    var k = fieldKind(p);
    if (k === "enum") return p.enum.some(function (e) { return e === v; }) ? null : T.oneOf;
    if (k === "int" && !(typeof v === "number" && isFinite(v) && Math.floor(v) === v)) return T.integer;
    if (k === "number" && !(typeof v === "number" && isFinite(v))) return T.number;
    if (k === "int" || k === "number") {
      if (typeof p.minimum === "number" && v < p.minimum) return T.atLeast + fmt(p.minimum, { compact: false }) + ".";
      if (typeof p.maximum === "number" && v > p.maximum) return T.atMost + fmt(p.maximum, { compact: false }) + ".";
    }
    if (k === "string") {
      if (typeof v !== "string") return T.oneOf;
      if (typeof p.maxLength === "number" && v.length > p.maxLength) return T.maxChars(p.maxLength);
      if (p.format === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return T.date;
      var re = patternOf(p);
      if (re && !re.test(v)) return T.pattern;
    }
    if (k === "bool" && typeof v !== "boolean") return T.oneOf;
    return null;
  }

  function checkForm(schema, data) {
    var props = isObj(schema) && isObj(schema.properties) ? schema.properties : {};
    var req = isObj(schema) && Array.isArray(schema.required) ? schema.required : [];
    var errors = {};
    data = isObj(data) ? data : {};
    Object.keys(props).forEach(function (k) {
      var m = checkValue(props[k], data[k], req.indexOf(k) >= 0);
      if (m) errors[k] = m;
    });
    return { valid: Object.keys(errors).length === 0, errors: errors };
  }

  // The UI schema (JSON Forms' idea, its subset): VerticalLayout, HorizontalLayout and Group hold elements; a Control
  // names a property by its scope ("#/properties/x"), with an optional label (false: none) and options (multi: a
  // text area; placeholder; wide: the whole row). Properties no Control names follow at the end, noted.
  var UI_KEYS = ["type", "elements", "scope", "label", "options"];

  // hubui.form(el, schema, ui, opts): the form, its fields labelled, their hints and errors tied to them
  // (aria-describedby), checked on submit (the first wrong field focused) and as a field changes.
  // opts: value (the data to start from), submit(data, handle) (may return a promise: the button waits),
  // submitLabel, change(data, handle), clear (true: back to the start values after a submit), id (a prefix for the
  // fields' ids). Returns a handle: el, notes, value(), set(data), check(), reset(), field(key).
  var FORM_KEYS = ["value", "submit", "submitLabel", "change", "clear", "id"];

  hubui.form = function (el, schema, ui, opts) {
    opts = opts || {};
    var host = target(el);
    var notes = [];
    noteUnknown(opts, FORM_KEYS, "form", notes);
    schema = isObj(schema) ? schema : {};
    if (schema.type !== undefined && schema.type !== "object") notes.push("form: a schema of type " + schema.type + " is not an object: read as one");
    var props = isObj(schema.properties) ? schema.properties : {};
    var req = Array.isArray(schema.required) ? schema.required : [];
    var prefix = opts.id || nextId("hf");
    var fields = {};
    var start = Object.assign({}, opts.value || {});

    clear(host);
    var form = node("form", "form ui-form");
    form.noValidate = true;
    form.setAttribute("novalidate", "");

    function fieldFor(key, ctl) {
      var p = props[key];
      var kind = fieldKind(p);
      if (isObj(p)) noteUnknown(p, SCHEMA_KEYS.concat(kind === "json" ? ["properties", "items", "required"] : []), "property " + key, notes);
      if (kind === "json") notes.push("property " + key + ": a deeper schema, a JSON text field here");
      var o = isObj(ctl) && isObj(ctl.options) ? ctl.options : {};
      var labelText = isObj(ctl) && ctl.label === false ? null : textOf(isObj(ctl) && ctl.label ? ctl.label : p && p.title, key);
      var id = prefix + "-" + key.replace(/[^\w-]/g, "_");
      var wrap = node("div", "field ui-form-field" + (o.wide ? " ui-form-wide" : ""));
      wrap.setAttribute("data-key", key);
      var c;
      if (kind === "bool") {
        var lab = node("label", "ui-form-check");
        c = node("input");
        c.type = "checkbox";
        c.id = id;
        lab.appendChild(c);
        lab.appendChild(node("span", null, labelText || key));
        wrap.appendChild(lab);
      } else {
        if (labelText !== null) {
          var l = node("label", null, labelText);
          l.htmlFor = id;
          l.setAttribute("for", id);
          wrap.appendChild(l);
        }
        if (kind === "enum") {
          c = node("select");
          if (req.indexOf(key) < 0 || p.default === undefined) c.appendChild(option("", o.none !== undefined ? String(o.none) : hubui.text.choose, true));
          p.enum.forEach(function (v, i) { c.appendChild(option(String(i), o.labels && o.labels[String(v)] !== undefined ? String(o.labels[String(v)]) : String(v))); });
        } else if (kind === "json" || o.multi) {
          c = node("textarea", kind === "json" ? "ui-form-json" : null);
          c.rows = o.rows || (kind === "json" ? 6 : 3);
          if (kind === "json") c.spellcheck = false;
        } else {
          c = node("input");
          if (kind === "int" || kind === "number") {
            c.type = "number";
            c.step = kind === "int" ? "1" : typeof p.multipleOf === "number" ? String(p.multipleOf) : "any";
            c.inputMode = kind === "int" ? "numeric" : "decimal";
            if (typeof p.minimum === "number") c.min = String(p.minimum);
            if (typeof p.maximum === "number") c.max = String(p.maximum);
          } else {
            c.type = { date: "date", time: "time", email: "email", uri: "url" }[p.format] || "text";
          }
        }
        if (kind === "string" && typeof p.maxLength === "number") c.maxLength = p.maxLength;
        if (kind === "string" && patternOf(p)) c.setAttribute("pattern", p.pattern);
        if (o.placeholder) c.placeholder = String(o.placeholder);
        c.id = id;
        if (labelText === null) c.setAttribute("aria-label", textOf(p && p.title, key));
        wrap.appendChild(c);
      }
      if (req.indexOf(key) >= 0) { c.required = true; c.setAttribute("aria-required", "true"); }
      var described = [];
      if (p && p.description) {
        var hint = node("p", "hint", textOf(p.description));
        hint.id = id + "-hint";
        described.push(hint.id);
        wrap.appendChild(hint);
      }
      var err = node("p", "ui-form-error");
      err.id = id + "-err";
      err.hidden = true;
      described.push(err.id);
      wrap.appendChild(err);
      c.setAttribute("aria-describedby", described.join(" "));
      c.setAttribute("data-key", key);
      var onChange = function () {
        showError(key, checkValue(props[key], read(key), req.indexOf(key) >= 0));
        if (opts.change) opts.change(value(), handle);
      };
      c.addEventListener("input", onChange);
      c.addEventListener("change", onChange);
      fields[key] = { el: c, err: err, kind: kind, wrap: wrap };
      return wrap;
    }

    function layout(u, parent) {
      if (!isObj(u)) return;
      noteUnknown(u, UI_KEYS, "ui " + (u.type || "element"), notes);
      if (u.type === "Control") {
        var m = /^#\/properties\/(.+)$/.exec(u.scope || "");
        if (!m || !Object.prototype.hasOwnProperty.call(props, m[1])) { notes.push("ui: control " + u.scope + " names no property: left out"); return; }
        if (fields[m[1]]) { notes.push("ui: " + m[1] + " placed twice: the first kept"); return; }
        parent.appendChild(fieldFor(m[1], u));
        return;
      }
      var box;
      if (u.type === "Group") {
        box = node("fieldset", "ui-form-group");
        if (u.label) box.appendChild(node("legend", null, textOf(u.label)));
      } else if (u.type === "HorizontalLayout") box = node("div", "ui-form-row");
      else {
        if (u.type !== "VerticalLayout") notes.push("ui: a " + u.type + " is not known to this kit: read as a VerticalLayout");
        box = node("div", "ui-form-col");
      }
      (Array.isArray(u.elements) ? u.elements : []).forEach(function (x) { layout(x, box); });
      parent.appendChild(box);
    }

    if (isObj(ui)) layout(ui, form);
    Object.keys(props).forEach(function (k) {
      if (fields[k]) return;
      if (isObj(ui)) notes.push("ui: property " + k + " named by no control: placed at the end");
      form.appendChild(fieldFor(k, null));
    });

    var actions = node("div", "ui-form-actions");
    var send = node("button", "btn primary", opts.submitLabel || hubui.text.submit);
    send.type = "submit";
    actions.appendChild(send);
    form.appendChild(actions);
    host.appendChild(form);

    function read(key) {
      var f = fields[key], p = props[key], c = f.el;
      if (f.kind === "bool") return !!c.checked;
      var raw = String(c.value === undefined || c.value === null ? "" : c.value);
      if (f.kind === "enum") return raw === "" ? undefined : p.enum[Number(raw)];
      raw = f.kind === "json" ? raw : raw.trim();
      if (raw === "") return undefined;
      if (f.kind === "int" || f.kind === "number") { var n = Number(raw.replace(",", ".")); return isFinite(n) ? n : raw; }
      if (f.kind === "json") { try { return JSON.parse(raw); } catch (e) { return { __bad: raw }; } }
      return raw;
    }

    function write(key, v) {
      var f = fields[key], p = props[key], c = f.el;
      if (f.kind === "bool") { c.checked = v === true; return; }
      if (f.kind === "enum") { var i = v === undefined ? -1 : p.enum.indexOf(v); c.value = i < 0 ? "" : String(i); return; }
      if (f.kind === "json") { c.value = v === undefined ? "" : JSON.stringify(v, null, 2); return; }
      c.value = v === undefined || v === null ? "" : String(v);
    }

    function value() {
      var out = {};
      Object.keys(fields).forEach(function (k) { var v = read(k); if (v !== undefined) out[k] = v; });
      return out;
    }

    function showError(key, msg) {
      var f = fields[key];
      f.err.textContent = msg || "";
      f.err.hidden = !msg;
      f.el.setAttribute("aria-invalid", msg ? "true" : "false");
    }

    function checkAll() {
      var data = value();
      var errors = {};
      Object.keys(fields).forEach(function (k) {
        var v = data[k];
        var m = fields[k].kind === "json" && isObj(v) && v.__bad !== undefined ? hubui.text.json : checkValue(props[k], v, req.indexOf(k) >= 0);
        if (m) errors[k] = m;
        showError(k, m);
      });
      return { valid: Object.keys(errors).length === 0, errors: errors, value: data };
    }

    function set(data) {
      data = isObj(data) ? data : {};
      Object.keys(fields).forEach(function (k) {
        var v = data[k] !== undefined ? data[k] : props[k] && props[k].default;
        write(k, v);
        showError(k, null);
      });
    }

    form.addEventListener("submit", function (e) {
      if (e && e.preventDefault) e.preventDefault();
      var r = checkAll();
      if (!r.valid) {
        var first = Object.keys(fields).filter(function (k) { return r.errors[k]; })[0];
        if (first && fields[first].el.focus) fields[first].el.focus();
        return;
      }
      if (!opts.submit) return;
      var p = opts.submit(r.value, handle);
      if (p && typeof p.then === "function") {
        send.disabled = true;
        p.then(function (res) {
          send.disabled = false;
          if (opts.clear && res !== false) set(start);
        }, function () { send.disabled = false; });
      } else if (opts.clear && p !== false) set(start);
    });

    var handle = {
      el: form,
      notes: notes,
      value: value,
      set: set,
      check: checkAll,
      reset: function () { set(start); },
      field: function (key) { return fields[key] ? fields[key].el : null; }
    };
    set(start);
    return handle;
  };
  hubui.form.check = checkForm;
})(typeof globalThis !== "undefined" ? globalThis : this);
