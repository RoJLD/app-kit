// {name} on this PC. The hub starts its bundle (`hub.ps1 launch {id}`) with --port and gives it HUB_ROOT, which the menu
// of hubs and the reads of the hub itself need; `pnpm start` runs these sources alone, and what needs the hub then says
// so. A hub shows what others keep: it has no store of its own (kit/README.md, « The hub template »), only the last
// answers of its reads, in data/reads, out of git.
import { join } from "node:path";
import { privateData } from "@hub/web-kit/alone/private";
import { createHubReads } from "@hub/web-kit/hub/reads";
import { portFrom, startServer } from "@hub/web-kit/server/node";
import { reads } from "../reads.ts";
import { appRoot, hubServer } from "./serve.ts";

const root = appRoot();
// Not named after the placeholder in braces, which the kit replaces by the app's port, template literals included.
const listen = portFrom(process.argv.slice(2), process.env, { envVar: "{env_id}_PORT", fallback: {port}, name: "{id}" });
// The kept answers are their owner's alone on a machine other people use too.
privateData(root);
const kept = createHubReads({ reads: reads(), dir: join(root, "data", "reads"), log: (line) => console.error(`{id}: ${line}`) });
startServer({ fetch: hubServer({ reads: kept, port: listen, root }).fetch, port: listen }, () => console.log(`{id}: http://127.0.0.1:${listen}/`));
