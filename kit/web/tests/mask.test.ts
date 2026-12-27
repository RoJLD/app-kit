// The artifact faces' masking and leak check (ADR-053, in the kit since ADR-059), on planted values: this
// machine's paths and names, other drives, local ports, secrets by key and by shape, e-mail addresses.
import { describe, expect, it } from "vitest";
import { ALLOWED_HOSTS, externalLoads, faceMasks, findLeaks, maskData, maskPage } from "../src/face/mask.js";

const HOME = "C:\\Users\\plantedone"; // public-check:allow
const HUB = `${HOME}\\code\\planted-hub`;
const APP = "E:\\apps\\planted-app";
const LOCAL = `${HOME}\\AppData\\Local`;
const masks = faceMasks({
  roots: [{ value: HUB, as: "<hub>" }, { value: `${APP}\\`, as: "<app>" }, { value: "E:\\apps", as: "<code>" }, { value: "x", as: "<short>" }],
  home: HOME, localAppData: LOCAL, user: "plantedone", machines: ["QZHOST7", "qzhost7", ""],
});
const j = (s: string) => s.replace(/\\/g, "\\\\");
const token = "gh" + "p_" + "Zq".repeat(15);
const raw = JSON.stringify({
  machine: "QZHOST7", hub_root: HUB, app: `${APP}\\web`, fwd: "E:/apps/planted-app/data/x.db", cache: `${LOCAL}\\hub\\c.json`,
  list: [{ id: "a", url: "http://127.0.0.1:4321/", port: 4321, root: "D:\\other\\a", other: "F:/x/y", link: "https://example.org/a/b",
    note: "write to planted.person@example.org on qzhost7", api_token: 's3cr3t "value"', x: token }],
  config: { settings: [{ key: "serve.port", value: 8765 }, { key: "apps.a.root", value: `${HOME}\\apps\\a` }, { key: "bus.password", value: "hunter2" }] },
});

describe("faceMasks", () => {
  it("lists the paths longest first, each once, the short ones left out; the user and the machine once", () => {
    expect(masks.paths.map((p) => p.as)).toEqual(["<hub>", "~\\AppData\\Local", "<app>", "~", "<code>"]);
    expect(masks.paths.find((p) => p.as === "<app>")?.value).toBe(APP);
    expect(masks.names).toEqual([{ value: "plantedone", as: "user" }, { value: "QZHOST7", as: "machine" }]);
    expect(faceMasks({})).toEqual({ paths: [], names: [] });
  });
});

describe("maskData", () => {
  const { text, counts } = maskData(raw, masks);
  const d = JSON.parse(text);

  it("leaves no path, name, port, secret or address of the planted data, and the JSON parses", () => {
    for (const v of ["QZHOST7", j(HUB), j(HOME), "plantedone", "4321", "8765", "planted.person", "s3cr3t", "ghp_", "hunter2", "D:\\\\", "F:/", "E:/apps"]) {
      expect(text.toLowerCase()).not.toContain(v.toLowerCase());
    }
    expect(d.hub_root).toBe("<hub>");
    expect(d.app).toBe("<app>\\web");
    expect(d.fwd).toBe("<app>/data/x.db");
    expect(d.cache).toBe("~\\AppData\\Local\\hub\\c.json");
    expect(d.machine).toBe("machine");
    expect(d.list[0].url).toBe("http://127.0.0.1:<port>/");
    expect(d.list[0].port).toBeNull();
    expect(d.list[0].root).toBe("<drive>\\other\\a");
    expect(d.list[0].other).toBe("<drive>/x/y");
    expect(d.list[0].link).toBe("https://example.org/a/b");
    expect(d.list[0].api_token).toBe("<masked>");
    expect(d.list[0].x).toBe("<masked>");
    expect(d.list[0].note).toBe("write to <email> on machine");
    expect(d.config.settings[0].value).toBeNull();
    expect(d.config.settings[1].value).toBe("~\\apps\\a");
    expect(d.config.settings[2].value).toBe("<masked>");
    expect(counts).toMatchObject({ names: 2, ports: 3, secrets: 3, emails: 1 });
    expect(counts.paths).toBeGreaterThanOrEqual(5);
    expect(counts.drives).toBe(2);
  });

  it("masks a path escaped twice (an answer kept as text in a fixture) without leaving a backslash behind", () => {
    const twice = JSON.stringify({ body: JSON.stringify({ root: `${HUB}\\x`, db: "D:\\data\\a.db" }) });
    const out = maskData(twice, masks).text;
    expect(JSON.parse(JSON.parse(out).body)).toEqual({ root: "<hub>\\x", db: "<drive>\\data\\a.db" });
    expect(findLeaks(twice, twice, masks)).toContain("a path of this machine (<hub>)");
    expect(findLeaks(out, out, masks)).toEqual([]);
  });

  it("masks a name or a drive right after a JSON escape, whose last character is no part of the word (Windows PowerShell's \\u0027)", () => {
    // As Windows PowerShell's ConvertTo-Json writes them: ' as \u0027, & as \u0026; and a line break before a name.
    const ps = String.raw`{"note":"\u0027plantedone\u0027 on \u0026QZHOST7","lines":"seen:\nplantedone\tqzhost7","at":"\u0027D:\\data\\a.db\u0027","fwd":"\u0026F:/x"}`;
    expect(findLeaks("", ps, masks)).toEqual(expect.arrayContaining(["the user's name", "the machine's name", "a drive path in the data"]));
    const { text, counts } = maskData(ps, masks);
    const d = JSON.parse(text);
    expect(d.note).toBe("'user' on &machine");
    expect(d.lines).toBe("seen:\nuser\tmachine");
    expect(d.at).toBe("'<drive>\\data\\a.db'");
    expect(d.fwd).toBe("&<drive>/x");
    expect(counts).toMatchObject({ names: 4, drives: 2 });
    expect(findLeaks("", text, masks)).toEqual([]);
    // In the page too, and a word that only ends with the name is still another word.
    expect(maskPage(String.raw`<script>s = "\u0027plantedone\u0027, \u0027xplantedone"</script>`, masks)).toBe(String.raw`<script>s = "\u0027user\u0027, \u0027xplantedone"</script>`);
    expect(findLeaks(String.raw`"\u0027QZHOST7"`, "", masks)).toEqual(["the machine's name"]);
  });

  it("finds each planted value left, none once masked", () => {
    const leaks = findLeaks(raw, raw, masks);
    expect(leaks).toEqual(expect.arrayContaining([
      "a path of this machine (<hub>)", "the machine's name", "the user's name", "a drive path in the data", "a local port in the data",
      "a port number in the data", "a secret's value in the data", "a token", "an e-mail address in the data",
    ]));
    expect(findLeaks(text, text, masks)).toEqual([]);
  });
});

describe("maskPage", () => {
  it("masks the paths in every form and the names of 4 letters or more, never a short one", () => {
    const short = faceMasks({ user: "bob", machines: ["QZHOST7"], home: HOME });
    const page = `<script>const root = "${j(HOME)}\\\\x"; // ${HOME}\\y on QZHOST7, bob's ${HOME.replace(/\\/g, "/")}/z</script>`;
    const out = maskPage(page, short);
    expect(out).toBe(`<script>const root = "~\\\\x"; // ~\\y on machine, bob's ~/z</script>`);
    expect(findLeaks(out, "", short)).toEqual([]);
    expect(findLeaks(out, '{"by":"bob"}', short)).toEqual(["the user's name"]);
  });
});

describe("externalLoads", () => {
  it("reads the tags outside the inline scripts and the src assignments, each with its host and whether it is allowed", () => {
    const html = `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X"><link rel="icon" href="data:image/svg+xml,x">
<script src="https://cdn.jsdelivr.net/npm/a@1/a.js"></script><script>/* <script src="https://evil.example/x.js"> */ s.src = 'https://other.example/y.js';</script>
<script src="/local.js"></script>`;
    const loads = externalLoads(html);
    expect(loads).toEqual([
      { url: "https://cdn.jsdelivr.net/npm/a@1/a.js", host: "cdn.jsdelivr.net", allowed: true },
      { url: "/local.js", host: null, allowed: false },
      { url: "https://fonts.googleapis.com/css2?family=X", host: "fonts.googleapis.com", allowed: true },
      { url: "data:image/svg+xml,x", host: null, allowed: true },
      { url: "https://other.example/y.js", host: "other.example", allowed: false },
    ]);
    expect(ALLOWED_HOSTS).toContain("cdn.jsdelivr.net");
  });
});
