// {name} on invented data: no hub running, no program run, nothing kept on disk.
//
//   pnpm demo [--port <n>]     then open the address it prints
import { startDemo } from "@hub/web-kit/hub/demo";
import { hub } from "../src/app.ts";
import { reads } from "../src/reads.ts";
import { INVENTED } from "../tests/fixtures/invented.ts";

await startDemo(hub, reads(), INVENTED, { envVar: "{env_id}_DEMO_PORT", fallback: {port} + 1 });
