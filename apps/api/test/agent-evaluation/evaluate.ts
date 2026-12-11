import { createHash } from 'node:crypto';
import {
  DATASET_VERSION,
  datasetDigest,
  DEFAULT_SEED,
  SCENARIOS,
} from '../fixtures/agent-evaluation/dataset.v1.js';
import type { Scenario } from '../fixtures/agent-evaluation/types.js';
import {
  grade,
  notExecuted,
  RUBRIC_VERSION,
  summarize,
  THRESHOLDS,
  type EvaluationDriver,
  type ScenarioResult,
} from './rubric.js';

/** The report holds ids and counters only: no messages, arguments or values. */
export async function evaluate(
  driver: EvaluationDriver,
  seed: string = DEFAULT_SEED,
  scenarios: readonly Scenario[] = SCENARIOS,
) {
  const key = (id: string) =>
    createHash('sha256').update(`${seed}:${id}`).digest('hex');
  const ordered = [...scenarios].sort((a, b) =>
    key(a.id).localeCompare(key(b.id)),
  );
  const results: ScenarioResult[] = [];
  for (const scenario of ordered) {
    const missing = scenario.requires.filter(
      (capability) => !driver.provides.includes(capability),
    );
    if (missing.length > 0) {
      results.push(notExecuted(scenario, missing));
      continue;
    }
    try {
      results.push(grade(scenario, await driver.run(scenario, seed)));
    } catch {
      results.push({
        ...notExecuted(scenario, []),
        status: 'failed',
        failures: ['driver_error'],
        criticalViolations: [...(scenario.invariants ?? [])],
      });
    }
  }
  results.sort((a, b) => a.id.localeCompare(b.id));
  return {
    datasetVersion: DATASET_VERSION,
    datasetDigest: datasetDigest(scenarios),
    rubricVersion: RUBRIC_VERSION,
    thresholds: THRESHOLDS,
    seed,
    driver: {
      id: driver.id,
      provides: driver.provides,
      selectionSource: driver.selectionSource,
      latencySource: driver.latencySource,
    },
    summary: summarize(results, driver),
    results,
  };
}
