// {name} without the hub, and linked to it: status, open, stop, copy, update, link, unlink (
// ADR-2026-12-25-kit-alone; the kit's code, vendor/hub-web-kit/src/alone). install.ps1 -Alone -Apply makes its icons.
//
//   node tools/app.mjs status
//   node tools/app.mjs update --apply
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runAlone } from "../vendor/hub-web-kit/src/alone/index.ts";

process.exitCode = await runAlone(join(dirname(fileURLToPath(import.meta.url)), ".."), process.argv.slice(2));
