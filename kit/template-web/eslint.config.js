import js from "@eslint/js";
import tseslint from "typescript-eslint";

// The globals each runtime gives (named here rather than through another dependency).
const node = Object.fromEntries(["process", "Buffer", "console", "URL"].map((g) => [g, "readonly"]));
const browser = Object.fromEntries(
  ["window", "document", "navigator", "location", "localStorage", "sessionStorage", "fetch", "Response", "Request", "URL", "crypto",
    "AbortController", "atob", "btoa", "setTimeout", "clearTimeout", "setInterval", "console", "Intl", "TextEncoder"].map((g) => [g, "readonly"]),
);
const serviceWorker = { ...browser, self: "readonly", caches: "readonly", clients: "readonly" };

export default tseslint.config(
  // The kit's pieces (devkit/, bus/, ui/ and its vendored libraries, vendor/) are linted in the hub, not here.
  { ignores: ["node_modules/", ".venv/", "dist/", "coverage/", "reports/", "plugins/", ".claude-plugin/", "devkit/", "bus/", "ui/", "vendor/", "data/", "docs/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // hubui: the kit's UI layer, a classic script the page loads before its own (ui/hubui.js, ui/status.js, ui/look.js).
  { files: ["web/**/*.js"], languageOptions: { globals: { ...browser, hubui: "readonly" } } },
  { files: ["web/sw.js"], languageOptions: { globals: serviceWorker } },
  { files: ["tools/**/*.mjs", "*.mjs", "*.config.*"], languageOptions: { globals: node } },
);
