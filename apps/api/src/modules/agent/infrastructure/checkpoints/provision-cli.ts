import { provisionAgentCheckpoints } from './provision-agent-checkpoints.js';

try {
  await provisionAgentCheckpoints(
    process.env.AGENT_CHECKPOINT_PROVISION_URL ?? '',
    process.env.AGENT_CHECKPOINT_RUNTIME_ROLE ?? '',
  );
  console.log('Agent checkpoints provisioned.');
} catch {
  console.error(
    'Checkpoint provisioning failed. Check the configured role, connection and migration state.',
  );
  process.exitCode = 1;
}
