import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { realStackFile } from "./support";

// Drops the stack's child database and the optional WAHA container through
// the API workspace's script (it owns the PostgreSQL client). The API process
// itself is stopped by Playwright with its web server.
export default function teardown() {
  spawnSync(process.execPath, ["../api/scripts/e2e-web-stack.mjs", "--drop"], {
    stdio: "inherit",
    env: { ...process.env, E2E_STACK_FILE: realStackFile },
  });
  rmSync(realStackFile, { force: true });
}
