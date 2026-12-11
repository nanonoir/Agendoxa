// One-shot entrypoint for an external scheduler (cron, systemd timer, platform
// job). Exit 0 only after the DELETE statement returned; any failure is exit 1
// with a generic message, so a scheduler cannot mistake a failed or skipped run
// for success. Output is counts only.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  readIdempotencyPurgeConfig,
  runIdempotencyPurge,
} from './purge-expired-idempotency.js';

const rootEnv = fileURLToPath(
  new URL('../../../../../../.env', import.meta.url),
);
try {
  try {
    if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  } catch {
    throw new Error('Could not load the idempotency purge environment');
  }
  const config = readIdempotencyPurgeConfig();
  try {
    const result = await runIdempotencyPurge(config);
    console.log(
      `idempotency-purge ok deleted=${String(result.deleted)} batch=${String(result.batchSize)} backlog=${result.backlogPossible ? 'possible' : 'none'}`,
    );
  } catch {
    // Driver errors can include connection details; never print them here.
    throw new Error(
      'Idempotency purge failed; check credentials, connectivity, privileges and timeouts',
    );
  }
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Idempotency purge failed',
  );
  process.exitCode = 1;
}
