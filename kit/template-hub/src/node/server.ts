// {name} on this PC. The hub starts its bundle (`hub.ps1 launch {id}`) with --port and gives it HUB_ROOT, which the menu
// of hubs and the reads of the hub itself need; `pnpm start` runs these sources alone, and what needs the hub then says
// so. A hub shows what others keep: it has no store of its own (kit/README.md, « The hub template »), only the last
// answers of its reads, in data/reads, out of git.
import { startHub } from "@hub/web-kit/hub/serve";
import { hub } from "../app.ts";
import { reads } from "../reads.ts";

startHub(hub, reads(), { envVar: "{env_id}_PORT", fallback: {port} });
