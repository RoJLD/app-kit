/* The hub kit's renderers (ADR-066). A classic script, no build step: <script src="/ui/hubui.js"></script> (or an import for its effect) sets
   globalThis.hubui, and a later slice adds its renderers to the same object. Load tokens.css and base.css first.

   - hubui.chart(el, spec, opts): a Vega-Lite spec drawn with the vendored Vega (ui/vendor/, hub.ps1 vendor kit, ADR-057),
     loaded on the first chart only, with the CSP-safe expression interpreter (no eval), the kit theme built from the
     tokens (the dataviz marks), a tooltip on every mark and a table view beside it. Offline or blocked, the table stays.
   - hubui.specs.line(rows, o), hubui.specs.bars(rows, o): Vega-Lite specs that follow the dataviz rules (a crosshair
     and one tooltip for every series, end labels up to four series, bars 22 px thick with the value at the tip).
   - hubui.stat, hubui.spark, hubui.meter: own SVG and HTML, no library.
   - hubui.theme(): the Vega-Lite config from the tokens, as the page shows them now.
   - hubui.table, hubui.settings, hubui.form (ADR-078): in ui/hubui-forms.js since kit 0.34.0, loaded after this file
     by a page that uses them (page.js does).
   - hubui.act(button, work, o), hubui.busy(button, work, o): feedback on every action:
     the button busy from the click (aria-busy) until the work ends, its outcome written in place.
   Every label is written with textContent: series and category names are data, never HTML. */
(function (root) {
  "use strict";
  var hubui = root.hubui || (root.hubui = {});
  var doc = root.document;
  var here = doc && doc.currentScript && doc.currentScript.src ? doc.currentScript.src.replace(/[^/]*$/, "") : "/ui/";

  hubui.version = "1";
  hubui.base = hubui.base || here;
  hubui.vendor = {
    vega: "vendor/vega/vega.min.js",
    vegaLite: "vendor/vega-lite/vega-lite.min.js",
    interpreter: "vendor/vega-interpreter/vega-interpreter.min.js"
  };
  hubui.text = Object.assign({
    table: "Voir les données",
    unavailable: "Graphique indisponible : ",
    trend: "Tendance",
    from: "de",
    to: "à",
    warn: "Attention",
    critical: "Critique",
    vs: "vs",
    done: "Fait.",
    failed: "Échec : "
  }, hubui.text || {});

  // ---------------------------------------------------------------- small helpers

  function node(tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }

  var SVG = "http://www.w3.org/2000/svg";
  function svgNode(tag, attrs) {
    var e = doc.createElementNS(SVG, tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, String(attrs[k]));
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

  // A number for people: in full under 10,000, compact from there (12,9 k), in the page's language.
  function fmt(n, o) {
    if (typeof n !== "number" || !isFinite(n)) return n === null || n === undefined ? "" : String(n);
    o = o || {};
    var opts = { maximumFractionDigits: o.digits === undefined ? (Math.abs(n) < 10 ? 2 : 1) : o.digits };
    if (o.compact !== false && Math.abs(n) >= 10000) opts.notation = "compact";
    try { return new Intl.NumberFormat(lang(), opts).format(n); } catch (e) { return String(n); }
  }
  hubui.format = fmt;

  // The tokens as the page shows them now: light-dark() resolved by the browser through a probe element.
  var probe = null;
  function resolve(name, prop) {
    if (!probe) {
      probe = node("span");
      probe.setAttribute("aria-hidden", "true");
      probe.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden";
      doc.documentElement.appendChild(probe);
    }
    if (prop === "font") {
      probe.style.fontFamily = "var(" + name + ")";
      return root.getComputedStyle(probe).fontFamily;
    }
    probe.style.color = "";
    probe.style.color = "var(" + name + ")";
    return root.getComputedStyle(probe).color;
  }

  function tokens() {
    var t = {};
    ["bg", "panel", "ink", "mute", "line", "rule", "accent", "good", "warn", "serious", "critical"].forEach(function (k) {
      t[k] = resolve("--ui-" + k);
    });
    t.series = [];
    for (var i = 1; i <= 8; i++) t.series.push(resolve("--ui-series-" + i));
    t.font = resolve("--ui-font", "font") || "system-ui, sans-serif";
    return t;
  }
  hubui.tokens = tokens;

  // A colour between a and b in the browser's own mixing (oklab), resolved to rgb.
  function mix(a, b, pct) {
    if (!probe) resolve("--ui-ink");
    probe.style.color = "color-mix(in oklab, " + a + " " + pct + "%, " + b + ")";
    return root.getComputedStyle(probe).color;
  }

  // ---------------------------------------------------------------- the Vega-Lite theme

  // The config every chart gets (a spec's own config wins, key by key): the dataviz marks (2 px lines, 8 px markers
  // with a 2 px surface ring, 4 px rounded data ends, a 2 px surface gap, 10 % area wash), recessive solid hairline
  // axes, text in the inks (never a series colour), the categorical series in their fixed order, a sequential ramp of
  // one hue and a diverging pair with a grey midpoint, a tooltip on every mark.
  function theme() {
    var t = tokens();
    var label = { labelColor: t.mute, titleColor: t.mute, labelFont: t.font, titleFont: t.font, labelFontSize: 12, titleFontSize: 12, titleFontWeight: "normal" };
    return {
      background: "transparent",
      padding: 4,
      font: t.font,
      view: { stroke: null, discreteWidth: { step: 32 }, discreteHeight: { step: 32 } },
      title: { anchor: "start", color: t.ink, subtitleColor: t.mute, font: t.font, subtitleFont: t.font, fontSize: 14, fontWeight: 600, subtitleFontSize: 12, subtitleFontWeight: "normal", offset: 12 },
      axis: Object.assign({ domainColor: t.rule, tickColor: t.rule, gridColor: t.line, domainWidth: 1, tickWidth: 1, gridWidth: 1, gridDash: [], labelPadding: 6, titlePadding: 8, labelOverlap: true }, label),
      axisX: { grid: false, tickSize: 4 },
      axisY: { domain: false, ticks: false },
      axisBand: { grid: false, ticks: false },
      axisQuantitative: { tickCount: 5 },
      axisTemporal: { tickCount: 6 },
      timeFormat: "%e %b %Y",
      legend: Object.assign({ orient: "top", direction: "horizontal", labelColor: t.ink, symbolSize: 80, symbolStrokeWidth: 2, columnPadding: 16, offset: 8 }, label, { labelColor: t.ink }),
      header: Object.assign({ labelColor: t.ink }, label),
      range: {
        category: t.series,
        ramp: [mix(t.series[0], t.panel, 15), mix(t.series[0], t.panel, 55), t.series[0], mix(t.series[0], t.ink, 55)],
        heatmap: [mix(t.series[0], t.panel, 15), mix(t.series[0], t.panel, 55), t.series[0], mix(t.series[0], t.ink, 55)],
        diverging: [t.series[1], mix(t.series[1], t.line, 45), t.line, mix(t.series[0], t.line, 45), t.series[0]]
      },
      scale: { bandPaddingInner: 0.3, bandPaddingOuter: 0.2 },
      mark: { color: t.series[0], tooltip: true },
      line: { strokeWidth: 2, strokeCap: "round", strokeJoin: "round" },
      trail: { strokeCap: "round" },
      point: { size: 64, filled: true, stroke: t.panel, strokeWidth: 2 },
      circle: { size: 64, stroke: t.panel, strokeWidth: 2 },
      square: { size: 64, stroke: t.panel, strokeWidth: 2 },
      bar: { cornerRadiusEnd: 4, stroke: t.panel, strokeWidth: 1 },
      rect: { stroke: t.panel, strokeWidth: 1 },
      arc: { stroke: t.panel, strokeWidth: 2 },
      area: { fillOpacity: 0.1, line: { strokeWidth: 2 } },
      rule: { color: t.rule, strokeWidth: 1 },
      tick: { thickness: 2 },
      text: { color: t.ink, font: t.font, fontSize: 12 }
    };
  }
  hubui.theme = theme;

  function isObj(v) { return v && typeof v === "object" && !Array.isArray(v); }
  function merge(a, b) {
    var out = Object.assign({}, a);
    for (var k in b) if (Object.prototype.hasOwnProperty.call(b, k)) out[k] = isObj(a[k]) && isObj(b[k]) ? merge(a[k], b[k]) : b[k];
    return out;
  }

  // Vega's number and time locales from Intl, in the page's language (decimal comma, narrow space, French months).
  function locale() {
    var l = lang();
    var parts = {};
    try { new Intl.NumberFormat(l).formatToParts(1234567.5).forEach(function (p) { parts[p.type] = p.value; }); } catch (e) { }
    var names = function (opt, n, date) {
      var out = [];
      for (var i = 0; i < n; i++) {
        try { out.push(new Intl.DateTimeFormat(l, opt).format(date(i))); } catch (e) { out.push(String(i)); }
      }
      return out;
    };
    var day = function (i) { return new Date(2023, 0, 1 + i); }; // 2023-01-01 is a Sunday
    var month = function (i) { return new Date(2023, i, 1); };
    return {
      number: { decimal: parts.decimal || ".", thousands: parts.group || ",", grouping: [3], currency: ["", " €"] },
      time: {
        dateTime: "%x %X", date: "%d/%m/%Y", time: "%H:%M:%S", periods: ["AM", "PM"],
        days: names({ weekday: "long" }, 7, day), shortDays: names({ weekday: "short" }, 7, day),
        months: names({ month: "long" }, 12, month), shortMonths: names({ month: "short" }, 12, month)
      }
    };
  }

  hubui.locale = locale;

  // ---------------------------------------------------------------- loading the vendored Vega

  var loading = null;
  function script(src) {
    return new Promise(function (ok, ko) {
      var s = doc.createElement("script");
      s.src = src;
      s.async = false;
      s.onload = function () { ok(); };
      s.onerror = function () { ko(new Error("could not load " + src)); };
      doc.head.appendChild(s);
    });
  }
  // Loads Vega, Vega-Lite and the interpreter once, in that order (the interpreter adds expressionInterpreter to the
  // vega global); a page that already has them loads nothing.
  hubui.load = function () {
    if (root.vega && root.vegaLite && root.vega.expressionInterpreter) return Promise.resolve(root.vega);
    if (loading) return loading;
    var base = hubui.base.replace(/\/?$/, "/");
    loading = (root.vega ? Promise.resolve() : script(base + hubui.vendor.vega))
      .then(function () { return root.vegaLite ? null : script(base + hubui.vendor.vegaLite); })
      .then(function () { return root.vega.expressionInterpreter ? null : script(base + hubui.vendor.interpreter); })
      .then(function () {
        if (!root.vega || !root.vegaLite || !root.vega.expressionInterpreter) throw new Error("vega, vega-lite or its interpreter did not load");
        return root.vega;
      });
    loading.catch(function () { loading = null; });
    return loading;
  };

  // ---------------------------------------------------------------- the tooltip

  var tip = null;
  function tipNode() {
    if (!tip) {
      tip = node("div", "ui-tip");
      tip.setAttribute("aria-hidden", "true");
      tip.hidden = true;
      doc.body.appendChild(tip);
    }
    return tip;
  }

  function show(v) { return typeof v === "number" ? fmt(v) : v instanceof Date ? v.toLocaleDateString(lang()) : String(v); }

  // Vega's tooltip handler: the values lead (strong), the names follow (muted), each row keyed by a short stroke of
  // its series colour when the chart has a colour scale that knows the name.
  function tooltipFor(getView) {
    return function (handler, event, item, value) {
      var t = tipNode();
      if (value === null || value === undefined || value === "") { t.hidden = true; return; }
      while (t.firstChild) t.removeChild(t.firstChild);
      var color = null;
      try { color = getView().scale("color"); } catch (e) { color = null; }
      var markColor = item && (item.mark && item.mark.marktype === "line" ? item.stroke : item.fill || item.stroke);
      if (isObj(value)) {
        var keys = Object.keys(value);
        keys.forEach(function (k) {
          var row = node("div", "ui-tip-row");
          var key = node("span", "ui-tip-key");
          var c = color && color.domain && color.domain().indexOf(k) >= 0 ? color(k) : keys.length === 1 ? markColor : null;
          if (c) key.style.background = c; else key.style.visibility = "hidden";
          row.appendChild(key);
          row.appendChild(node("strong", null, show(value[k])));
          row.appendChild(node("span", "ui-tip-name", k));
          t.appendChild(row);
        });
      } else {
        t.appendChild(node("strong", null, show(value)));
      }
      t.hidden = false;
      var x = event.clientX + 14, y = event.clientY + 14;
      var w = t.offsetWidth, h = t.offsetHeight;
      if (x + w > root.innerWidth - 8) x = Math.max(8, event.clientX - w - 14);
      if (y + h > root.innerHeight - 8) y = Math.max(8, event.clientY - h - 14);
      t.style.left = x + "px";
      t.style.top = y + "px";
    };
  }

  // ---------------------------------------------------------------- the table view

  function rowsOf(spec, view, opts) {
    if (Array.isArray(opts.rows)) return opts.rows;
    if (spec.data && Array.isArray(spec.data.values)) return spec.data.values;
    if (view) {
      try { return view.data(spec.data && spec.data.name ? spec.data.name : "source_0") || []; } catch (e) { return []; }
    }
    return [];
  }

  function fillTable(box, rows, columns) {
    while (box.firstChild) box.removeChild(box.firstChild);
    var cols = columns || [];
    if (!cols.length) {
      var seen = {};
      rows.slice(0, 50).forEach(function (r) {
        if (isObj(r)) Object.keys(r).forEach(function (k) { if (!seen[k] && k.charAt(0) !== "_" && k !== "Symbol(vega_id)") { seen[k] = true; cols.push(k); } });
      });
    }
    var table = node("table", "tbl");
    var head = node("thead");
    var hr = node("tr");
    var numeric = function (c) { return rows.some(function (r) { return isObj(r) && typeof r[c] === "number"; }); };
    cols.forEach(function (c) { var th = node("th", numeric(c) ? "num" : null, c); th.scope = "col"; hr.appendChild(th); });
    head.appendChild(hr);
    table.appendChild(head);
    var body = node("tbody");
    rows.forEach(function (r) {
      var tr = node("tr");
      cols.forEach(function (c) {
        var v = isObj(r) ? r[c] : r;
        var td = node("td", typeof v === "number" ? "num" : null, show(v === undefined || v === null ? "" : v));
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    table.appendChild(body);
    box.appendChild(table);
  }

  // ---------------------------------------------------------------- hubui.chart

  var live = [];
  var watching = false;
  function watchTheme() {
    if (watching || !root.MutationObserver) return;
    watching = true;
    var redraw = function () { live.slice().forEach(function (c) { c.redraw(); }); };
    new MutationObserver(redraw).observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette"] });
    if (root.matchMedia) {
      var mq = root.matchMedia("(prefers-color-scheme: dark)");
      if (mq.addEventListener) mq.addEventListener("change", redraw);
    }
  }

  function discrete(enc) { return enc && enc.x && (enc.x.type === "nominal" || enc.x.type === "ordinal"); }
  function composite(spec) { return spec.facet || spec.hconcat || spec.vconcat || spec.concat || spec.repeat; }

  // Draws a Vega-Lite spec into el: a figure with the plot and, beside it, a table view of its rows (built when it
  // opens). opts: rows (the table's rows when the spec's data is not inline), columns, table (false: none), label
  // (the plot's accessible name; the spec's description or title otherwise). Resolves to a handle: view, el,
  // update(values), redraw(), destroy(). Rejects when Vega cannot load; the table stays.
  hubui.chart = function (el, spec, opts) {
    opts = opts || {};
    var host = target(el);
    while (host.firstChild) host.removeChild(host.firstChild);
    var fig = node("figure", "fig ui-chart");
    var plot = node("div", "ui-chart-plot");
    fig.appendChild(plot);
    var current = Object.assign({}, spec);
    var view = null;
    var details = null;
    if (opts.table !== false) {
      details = node("details", "ui-chart-table");
      details.appendChild(node("summary", null, opts.tableLabel || hubui.text.table));
      var box = node("div", "scroll");
      details.appendChild(box);
      details.addEventListener("toggle", function () {
        if (details.open) fillTable(box, rowsOf(current, view, opts), opts.columns ? opts.columns.slice() : null);
      });
      fig.appendChild(details);
    }
    host.appendChild(fig);

    var handle = {
      el: fig,
      warnings: [],
      get view() { return view; },
      redraw: function () { return draw(); },
      update: function (values) {
        current = Object.assign({}, current, { data: Object.assign({}, current.data || {}, { values: values }) });
        if (opts.rows) opts.rows = values;
        if (details && details.open) details.dispatchEvent(new Event("toggle"));
        return draw();
      },
      destroy: function () {
        if (view) view.finalize();
        view = null;
        live = live.filter(function (c) { return c !== handle; });
        if (fig.parentNode) fig.parentNode.removeChild(fig);
      }
    };

    function draw() {
      return hubui.load().then(function (vega) {
        var full = Object.assign({}, current, { config: merge(theme(), current.config || {}) });
        if (full.width === undefined && !composite(full) && !discrete(full.encoding)) {
          full.width = "container";
          full.autosize = full.autosize || { type: "fit-x", contains: "padding" };
        }
        if (!full.description) {
          var title = typeof full.title === "string" ? full.title : full.title && full.title.text;
          full.description = opts.label || (Array.isArray(title) ? title.join(" ") : title) || undefined;
        }
        // Vega-Lite's warnings go to handle.warnings, not the console (a page's console stays for its own errors).
        var warnings = [];
        var logger = {
          level: function () { return logger; },
          warn: function () { warnings.push(Array.prototype.join.call(arguments, " ")); return logger; },
          info: function () { return logger; },
          debug: function () { return logger; },
          error: function () { warnings.push(Array.prototype.join.call(arguments, " ")); return logger; }
        };
        var compiled = root.vegaLite.compile(full, { logger: logger }).spec;
        handle.warnings = warnings;
        var runtime = vega.parse(compiled, null, { ast: true });
        if (view) view.finalize();
        while (plot.firstChild) plot.removeChild(plot.firstChild);
        var next = new vega.View(runtime, {
          renderer: "svg",
          container: plot,
          hover: true,
          expr: vega.expressionInterpreter,
          locale: locale(),
          tooltip: tooltipFor(function () { return next; })
        });
        view = next;
        return next.runAsync();
      }).then(function () {
        if (live.indexOf(handle) < 0) live.push(handle);
        watchTheme();
        return handle;
      }, function (err) {
        while (plot.firstChild) plot.removeChild(plot.firstChild);
        plot.appendChild(node("p", "mute ui-chart-error", hubui.text.unavailable + (err && err.message ? err.message : String(err))));
        throw err;
      });
    }
    return draw();
  };

  // ---------------------------------------------------------------- specs that follow the dataviz rules

  function distinct(rows, f) {
    var out = [];
    rows.forEach(function (r) { var v = r[f]; if (v !== undefined && v !== null && out.indexOf(v) < 0) out.push(v); });
    return out;
  }
  function esc(field) { return String(field).replace(/[.\[\]\\]/g, "\\$&"); }
  // Days written YYYY-MM-DD parse as UTC midnight: their span in days (1 for one day), or 0 when any x is not one.
  // The line preset draws them on a utc scale, never finer than a day, so no « 12 PM » tick falls between two days.
  function dayRange(rows, f) {
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < rows.length; i++) {
      var v = rows[i][f];
      if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return 0;
      var t = Date.parse(v);
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
    return rows.length ? Math.round((hi - lo) / 864e5) + 1 : 0;
  }

  hubui.specs = {
    // A line per series over x, one axis: a crosshair snaps to the nearest x and one tooltip lists every series;
    // a legend from two series, end labels up to four. o: x, y, series, xType (temporal by default), title,
    // subtitle, xTitle, yTitle, endLabels (false: none).
    line: function (rows, o) {
      o = o || {};
      var xType = o.xType || "temporal";
      var days = xType === "temporal" && dayRange(rows, o.x);
      var names = o.series ? distinct(rows, o.series).map(String) : [];
      var y = { field: o.y, type: "quantitative", title: o.yTitle === undefined ? null : o.yTitle };
      var lineEnc = { y: y };
      if (o.series) lineEnc.color = { field: o.series, type: "nominal", title: null, sort: names, legend: names.length > 1 ? { symbolType: "stroke" } : null };
      var hover = { name: "hover", select: { type: "point", fields: [o.x], nearest: true, on: "pointerover", clear: "pointerout" } };
      var tips = [{ field: o.x, type: xType, title: o.xTitle || o.x }];
      if (days) tips[0].timeUnit = "utcyearmonthdate";
      if (o.series) names.forEach(function (n) { tips.push({ field: esc(n), type: "quantitative", title: n }); });
      else tips.push({ field: o.y, type: "quantitative", title: o.yTitle || o.y });
      var layers = [
        { encoding: lineEnc, layer: [
          { mark: { type: "line", tooltip: false } },
          // the hover dots are decoration (the tooltip and the table view carry the values): aria false, or their
          // empty container is an unnamed graphics-symbol (axe svg-img-alt, ADR-087's -A11y pass)
          { transform: [{ filter: { param: "hover", empty: false } }], mark: { type: "point", tooltip: false, aria: false } }
        ] },
        { transform: o.series ? [{ pivot: o.series, value: o.y, groupby: [o.x] }] : [],
          mark: { type: "rule" },
          encoding: { opacity: { condition: { value: 1, param: "hover", empty: false }, value: 0 }, tooltip: tips },
          params: [hover] }
      ];
      if (o.series && names.length <= 4 && o.endLabels !== false) {
        layers.push({
          mark: { type: "text", align: "left", dx: 8, tooltip: false },
          encoding: {
            x: { aggregate: "max", field: o.x, type: xType },
            y: { aggregate: { argmax: o.x }, field: o.y, type: "quantitative" },
            text: { field: o.series, type: "nominal" }
          }
        });
      }
      var x = { field: o.x, type: xType, title: o.xTitle === undefined ? null : o.xTitle };
      if (days) {
        x.scale = { type: "utc" };
        if (days <= 14) x.axis = { tickCount: { interval: "day", step: days > 7 ? 2 : 1 } };
      }
      return {
        $schema: "https://vega.github.io/schema/vega-lite/v6.json",
        title: o.title ? (o.subtitle ? { text: o.title, subtitle: o.subtitle } : o.title) : undefined,
        data: { values: rows },
        height: o.height || 220,
        encoding: { x: x },
        layer: layers
      };
    },
    // Ranked bars, horizontal by default (category on y), one colour for one series, 22 px thick on a 32 px step,
    // the value at the tip; with o.series, grouped bars and a legend. o: x (the category), y (the value), series,
    // vertical, sort (false: data order), title, subtitle, valueTitle, labels (false: no value at the tip).
    bars: function (rows, o) {
      o = o || {};
      var cat = { field: o.x, type: "nominal", title: null, sort: o.sort === false || o.series ? null : { field: o.y, op: "sum", order: "descending" } };
      var val = { field: o.y, type: "quantitative", title: o.valueTitle === undefined ? null : o.valueTitle };
      var enc = o.vertical ? { x: cat, y: val } : { y: cat, x: val };
      if (o.series) {
        var names = distinct(rows, o.series).map(String);
        enc.color = { field: o.series, type: "nominal", title: null, sort: names };
        enc[o.vertical ? "xOffset" : "yOffset"] = { field: o.series, type: "nominal", sort: names };
      }
      enc.tooltip = [{ field: o.x, type: "nominal" }, { field: o.y, type: "quantitative" }].concat(o.series ? [{ field: o.series, type: "nominal" }] : []);
      var layers = [{ mark: { type: "bar" } }];
      if (!o.series && o.labels !== false) {
        layers.push({ mark: o.vertical ? { type: "text", baseline: "bottom", dy: -4, tooltip: false } : { type: "text", align: "left", dx: 4, tooltip: false },
          encoding: { text: { field: o.y, type: "quantitative", format: ",~r" } } });
      }
      var spec = {
        $schema: "https://vega.github.io/schema/vega-lite/v6.json",
        title: o.title ? (o.subtitle ? { text: o.title, subtitle: o.subtitle } : o.title) : undefined,
        data: { values: rows },
        encoding: enc,
        layer: layers
      };
      if (o.vertical) { spec.width = { step: o.series ? 16 * distinct(rows, o.series).length + 16 : 32 }; spec.height = o.height || 200; }
      else { spec.height = { step: o.series ? 16 * distinct(rows, o.series).length + 16 : 32 }; spec.width = "container"; spec.autosize = { type: "fit-x", contains: "padding" }; }
      if (o.series) spec.config = { scale: { bandPaddingInner: 0.2, offsetBandPaddingInner: 0.1 } };
      return spec;
    }
  };

  // ---------------------------------------------------------------- own SVG and HTML: spark, stat, meter

  // A sparkline: a 2 px line in the de-emphasis ink, the last point a dot in the accent with a surface ring; a gap
  // for a missing value. o: width (120), height (32), label (its accessible name), color, last (the dot's colour).
  hubui.spark = function (el, values, o) {
    o = o || {};
    var host = target(el);
    var w = o.width || 120, h = o.height || 32, pad = 5;
    var nums = values.filter(function (v) { return typeof v === "number" && isFinite(v); });
    var svg = svgNode("svg", { "class": "ui-spark", width: w, height: h, viewBox: "0 0 " + w + " " + h, role: "img" });
    var min = Math.min.apply(null, nums), max = Math.max.apply(null, nums);
    var first = nums[0], last = nums[nums.length - 1];
    svg.setAttribute("aria-label", o.label || (nums.length ? hubui.text.trend + " " + hubui.text.from + " " + fmt(first) + " " + hubui.text.to + " " + fmt(last) + " (min " + fmt(min) + ", max " + fmt(max) + ")" : hubui.text.trend));
    if (nums.length) {
      var span = max - min || 1;
      var step = values.length > 1 ? (w - 2 * pad) / (values.length - 1) : 0;
      var X = function (i) { return pad + i * step; };
      var Y = function (v) { return h - pad - ((v - min) / span) * (h - 2 * pad); };
      var d = "", pen = false, lastI = -1;
      values.forEach(function (v, i) {
        if (typeof v !== "number" || !isFinite(v)) { pen = false; return; }
        d += (pen ? "L" : "M") + X(i).toFixed(1) + " " + Y(v).toFixed(1);
        pen = true;
        lastI = i;
      });
      svg.appendChild(svgNode("path", { d: d, fill: "none", "class": "ui-spark-line", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", style: o.color ? "stroke:" + o.color : "" }));
      svg.appendChild(svgNode("circle", { cx: X(lastI).toFixed(1), cy: Y(last).toFixed(1), r: 4, "class": "ui-spark-dot", "stroke-width": 2, style: o.last ? "fill:" + o.last : "" }));
    }
    host.appendChild(svg);
    return svg;
  };

  // A stat tile: a label (sentence case), the value (auto-compact, proportional figures), an optional delta (signed,
  // against a named period, an arrow coloured by direction times whether up is good) and an optional trend.
  // d: label, value, unit, delta, period, good ("up" by default, "down", or "none"), trend (numbers), format (a
  // function for the value).
  hubui.stat = function (el, d) {
    var host = target(el);
    var tile = node("div", "ui-stat");
    tile.appendChild(node("div", "ui-stat-label", d.label));
    var value = node("div", "ui-stat-value", d.format ? d.format(d.value) : fmt(d.value));
    if (d.unit) value.appendChild(node("span", "ui-stat-unit", " " + d.unit));
    tile.appendChild(value);
    if (typeof d.delta === "number") {
      var good = d.good || "up";
      var tone = d.delta === 0 || good === "none" ? "flat" : (d.delta > 0) === (good === "up") ? "good" : "bad";
      var delta = node("div", "ui-stat-delta");
      delta.setAttribute("data-tone", tone);
      var arrow = node("span", "ui-stat-arrow", d.delta > 0 ? "▲" : d.delta < 0 ? "▼" : "●");
      arrow.setAttribute("aria-hidden", "true");
      delta.appendChild(arrow);
      delta.appendChild(doc.createTextNode(" " + (d.delta > 0 ? "+" : d.delta < 0 ? "−" : "") + fmt(Math.abs(d.delta)) + (d.deltaUnit || "") + (d.period ? " " + hubui.text.vs + " " + d.period : "")));
      tile.appendChild(delta);
    }
    if (Array.isArray(d.trend) && d.trend.length > 1) {
      var t = node("div", "ui-stat-trend");
      tile.appendChild(t);
      hubui.spark(t, d.trend, { label: d.trendLabel });
    }
    host.appendChild(tile);
    return tile;
  };

  // A meter: the fill carries the level (the accent, then warn, then critical past their thresholds, with the level's
  // word beside the value), the track a lighter step of the same colour. d: label, value, min (0), max (100), warn,
  // critical (thresholds; higher is worse unless d.lowerIsWorse), unit, format.
  hubui.meter = function (el, d) {
    var host = target(el);
    var min = d.min || 0, max = d.max === undefined ? 100 : d.max;
    var v = Math.max(min, Math.min(max, Number(d.value) || 0));
    var past = function (th) { return typeof th === "number" && (d.lowerIsWorse ? v <= th : v >= th); };
    var level = past(d.critical) ? "critical" : past(d.warn) ? "warn" : "ok";
    var box = node("div", "ui-meter");
    box.setAttribute("data-level", level);
    var head = node("div", "ui-meter-head");
    head.appendChild(node("span", "ui-meter-label", d.label));
    var val = node("span", "ui-meter-value", (d.format ? d.format(d.value) : fmt(d.value)) + (d.unit ? " " + d.unit : ""));
    if (level !== "ok") {
      var tag = node("span", "tag ui-meter-level", hubui.text[level]);
      val.appendChild(doc.createTextNode(" "));
      val.appendChild(tag);
    }
    head.appendChild(val);
    box.appendChild(head);
    var track = node("div", "ui-meter-track");
    track.setAttribute("role", "meter");
    track.setAttribute("aria-valuemin", String(min));
    track.setAttribute("aria-valuemax", String(max));
    track.setAttribute("aria-valuenow", String(v));
    track.setAttribute("aria-label", d.label ? String(d.label) : "");
    var fill = node("div", "ui-meter-fill");
    fill.style.width = (max > min ? ((v - min) / (max - min)) * 100 : 0).toFixed(1) + "%";
    track.appendChild(fill);
    box.appendChild(track);
    host.appendChild(box);
    return box;
  };

  // ---------------------------------------------------------------- tables, settings, forms: ui/hubui-forms.js
  // In their own file since kit 0.34.0. Until it is loaded each name says so at the
  // call, on the console and in the error it throws, rather than « undefined is not a function »; hubui-forms.js
  // replaces them, and one it set first is kept.

  function formsStub(name) {
    var f = function () {
      var msg = "hubui." + name + " is in ui/hubui-forms.js, which this page does not load: add " +
        "<script src=\"/ui/hubui-forms.js\"></script> after hubui.js (kit 0.34.0)";
      if (root.console && root.console.error) root.console.error(msg);
      throw new Error(msg);
    };
    f.stub = true;
    return f;
  }
  ["table", "settings", "form"].forEach(function (name) { if (!hubui[name]) hubui[name] = formsStub(name); });
  if (!hubui.form.check) hubui.form.check = formsStub("form.check");

  // ---------------------------------------------------------------- feedback on every action
  //. A button that starts an action
  // says so at once, in the click itself (aria-busy="true", the busy style of base.css: well within 100 ms), until the
  // action ends; then its outcome is written in place, in a live region beside it: data-ui-state="ok" or "error" (an
  // icon and the words, never a colour alone). A second click while it runs starts nothing.

  // Where an action's outcome is written: o.status (an element or a selector), else the element whose id the button
  // names in data-ui-status, else a <span class="ui-feedback" role="status"> laid once right after the button.
  function statusFor(btn, o) {
    if (o.status) return { el: target(o.status), own: false };
    var id = btn.getAttribute("data-ui-status");
    var named = id ? doc.getElementById(id) : null;
    if (named) return { el: named, own: false };
    var next = btn.nextElementSibling;
    if (next && next.classList && next.classList.contains("ui-feedback")) return { el: next, own: true };
    var span = node("span", "ui-feedback");
    span.setAttribute("role", "status");
    btn.parentNode.insertBefore(span, btn.nextSibling);
    return { el: span, own: true };
  }

  // The words an outcome callback gave: a string is written, false or null clears, anything else leaves the status
  // as the callback left it.
  function words(v) { return typeof v === "string" ? v : v === false || v === null ? "" : undefined; }
  function message(err) { return err && err.message ? err.message : String(err); }

  // hubui.busy(el, work, o): runs work (a function, sync or async, or a promise) with el shown busy, then shows its
  // outcome. o: status (where to write it), pending (words while it runs), ok (words, or a function of the result
  // returning words, or nothing when it updates the page itself; false: none; hubui.text.done by default), error (a
  // function of the error returning words, the same way; « Échec : » and its message by default). Resolves to the
  // work's result; rejects with its error, once shown.
  hubui.busy = function (el, work, o) {
    o = o || {};
    var btn = target(el);
    var out = statusFor(btn, o);
    btn.setAttribute("aria-busy", "true");
    btn.setAttribute("data-ui-state", "busy");
    out.el.setAttribute("data-ui-state", "busy");
    if (o.pending) out.el.textContent = o.pending;
    else if (out.own) out.el.textContent = "";
    function end(state, text) {
      btn.removeAttribute("aria-busy");
      btn.setAttribute("data-ui-state", state);
      out.el.setAttribute("data-ui-state", state);
      if (typeof text === "string") out.el.textContent = text;
    }
    var run;
    try { run = Promise.resolve(typeof work === "function" ? work() : work); } catch (e) { run = Promise.reject(e); }
    return run.then(function (value) {
      return Promise.resolve(typeof o.ok === "function" ? o.ok(value) : o.ok === undefined ? hubui.text.done : o.ok).then(function (text) {
        end("ok", words(text));
        return value;
      });
    }).catch(function (err) {
      var fallback = hubui.text.failed + message(err);
      var told;
      try { told = typeof o.error === "function" ? o.error(err) : fallback; } catch (e) { told = fallback; }
      return Promise.resolve(told).catch(function () { return fallback; }).then(function (text) {
        end("error", words(text));
        throw err;
      });
    });
  };

  // hubui.act(el, work, o): el's clicks run work through hubui.busy (o as there); a click while it runs is ignored.
  // Marks el with data-ui-act, the kit's sign that this button follows the convention. Returns el.
  hubui.act = function (el, work, o) {
    var btn = target(el);
    btn.setAttribute("data-ui-act", "");
    btn.addEventListener("click", function (ev) {
      if (btn.getAttribute("aria-busy") === "true") return;
      hubui.busy(btn, function () { return work(ev); }, o).catch(function () { return undefined; });
    });
    return btn;
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
