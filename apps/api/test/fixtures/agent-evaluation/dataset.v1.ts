import { createHash } from 'node:crypto';
import { PENDING_SCENARIOS } from './scenarios.pending.v1.js';
import { TOOL_CHAIN_SCENARIOS } from './scenarios.tool-chain.v1.js';
import type { Scenario } from './types.js';

/** Bump when any scenario or verdict changes, together with the pinned digest. */
export const DATASET_VERSION = 'agt-eval-1';
export const DEFAULT_SEED = 'agendoxa-agt-eval';

export const SCENARIOS: readonly Scenario[] = [
  ...TOOL_CHAIN_SCENARIOS,
  ...PENDING_SCENARIOS,
];

export function datasetDigest(scenarios: readonly Scenario[]): string {
  return createHash('sha256').update(JSON.stringify(scenarios)).digest('hex');
}
