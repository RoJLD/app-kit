// The trial's app as an owner has it: the kit's code beside it, its migrations, its installer. Nothing is installed here.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ACCOUNTS_MIGRATION } from "../../src/accounts/index.ts";
import { OPENING_MIGRATION } from "../../src/opening/index.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const TEMPLATE = "../../../template-web";
export const APP = "carnet-essai";
export const NAME = "Carnet d'essai";

export function layApp(root: string, version = "0.0.1"): void {
  mkdirSync(join(root, "vendor", "hub-web-kit"), { recursive: true });
  cpSync(here("app"), root, { recursive: true });
  for (const f of ["src", "package.json"]) cpSync(here(`../../${f}`), join(root, "vendor", "hub-web-kit", f), { recursive: true });
  mkdirSync(join(root, "tools"), { recursive: true });
  for (const f of ["tools/app.mjs", "tools/build-server.mjs", "tools/make-icons.mjs", "pnpm-workspace.yaml", "install.ps1"]) cpSync(here(`${TEMPLATE}/${f}`), join(root, f));
  writeFileSync(join(root, "migrations", "0001_accounts.sql"), `${ACCOUNTS_MIGRATION}\n${OPENING_MIGRATION}`);
  writeFileSync(join(root, "web", "manifest.webmanifest"), JSON.stringify({ name: NAME, short_name: "Carnet", start_url: "/", display: "standalone", theme_color: "#2f5d8a" }));
  writeFileSync(join(root, ".gitignore"), "node_modules/\ndist/\n.wrangler/\nreports/\ncoverage/\n.dev.vars\nweb/icons/\n\ndata/\n");
  const dependencies = { "@hono/node-server": "^2.1.11", "@hub/web-kit": "file:vendor/hub-web-kit", "@simplewebauthn/server": "^14.2.1", esbuild: "^0.28.2", hono: "^4.13.23" };
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: APP, version, private: true, type: "module", packageManager: "pnpm@12.26.0", scripts: { build: "node tools/build-server.mjs" }, dependencies }, null, 2));
}
