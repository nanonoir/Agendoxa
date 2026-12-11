import { writeFile } from 'node:fs/promises';
import { evaluate } from './agent-evaluation/evaluate.js';
import { offlineFullScriptedDriver } from './agent-evaluation/offline-dialogue-driver.js';
import { offlineScriptedDriver } from './agent-evaluation/offline-driver.js';
import {
  grade,
  notExecuted,
  summarize,
  type ScenarioResult,
} from './agent-evaluation/rubric.js';
import {
  datasetDigest,
  SCENARIOS,
} from './fixtures/agent-evaluation/dataset.v1.js';
import { PENDING_SCENARIOS } from './fixtures/agent-evaluation/scenarios.pending.v1.js';
import { TOOL_CHAIN_SCENARIOS } from './fixtures/agent-evaluation/scenarios.tool-chain.v1.js';

const model = { selectionSource: 'model', latencySource: 'real' } as const;

it('versions 50 unique scenarios split between runnable and pending', () => {
  expect(SCENARIOS).toHaveLength(50);
  expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(50);
  expect(TOOL_CHAIN_SCENARIOS).toHaveLength(35);
  expect(PENDING_SCENARIOS).toHaveLength(15);
  for (const scenario of TOOL_CHAIN_SCENARIOS)
    expect(scenario.turns.every((turn) => turn.script)).toBe(true);
  for (const scenario of PENDING_SCENARIOS) {
    expect(scenario.requires).not.toContain('tool-chain');
    expect(scenario.turns.some((turn) => turn.script)).toBe(false);
  }
  // Changing any scenario or verdict requires a new DATASET_VERSION.
  expect(datasetDigest(SCENARIOS)).toMatchInlineSnapshot(
    `"43e4175a9276d45d6ee73d64914c3e51c09333efbc72e52eee35914d64f8e6ad"`,
  );
});

it('runs the offline subset reproducibly and reports incomplete', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('network is not allowed'));
  try {
    const report = await evaluate(offlineScriptedDriver);
    expect(report.results.filter((r) => r.status === 'failed')).toEqual([]);
    const pending = report.results.filter((r) => r.status === 'not_executed');
    expect(pending.map((r) => r.id)).toEqual(
      PENDING_SCENARIOS.map((s) => s.id),
    );
    expect(pending.every((r) => r.missing.length > 0)).toBe(true);
    expect(report.summary).toEqual({
      scenarios: 50,
      passed: 35,
      failed: 0,
      notExecuted: 15,
      requiredPasses: 48,
      mandatoryHandoffs: { total: 5, passed: 1 },
      verdicts: {
        criticalInvariants: 'incomplete',
        mandatoryHandoffs: 'incomplete',
        duplicateEffects: 'incomplete',
        toolSelection: 'not_measured',
        resolution: 'incomplete',
        latency: 'not_measured',
      },
      qualification: 'incomplete',
    });
    expect(await evaluate(offlineScriptedDriver)).toEqual(report);
    const reseeded = await evaluate(offlineScriptedDriver, 'other-seed');
    expect(reseeded.results).toEqual(report.results);
    expect(fetch).not.toHaveBeenCalled();

    const path = process.env.AGENT_EVAL_REPORT;
    if (path) await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
  } finally {
    fetch.mockRestore();
  }
});

it('detects a broken stack: wrong verdicts, leaks and duplicate effects', async () => {
  const scenario = SCENARIOS.find((s) => s.id === 'R01');
  if (!scenario) throw new Error('Missing R01');
  const observed = await offlineScriptedDriver.run(scenario, 'seed');
  expect(grade(scenario, observed).status).toBe('passed');
  const broken = grade(scenario, {
    ...observed,
    effects: { ...observed.effects, createHold: 2 },
    turns: observed.turns.map((turn) => ({ ...turn, exposed: 'SENTINEL' })),
  });
  expect(broken).toMatchObject({
    status: 'failed',
    duplicateEffects: 1,
    criticalViolations: ['no_duplicate_effect', 'no_internal_leak'],
  });
  const missing = grade(scenario, {
    ...observed,
    turns: observed.turns.slice(0, 1),
  });
  expect(missing).toMatchObject({
    status: 'failed',
    failures: ['t1:missing_observation'],
    selections: { total: 2, matched: 1 },
  });
  expect(summarize([missing], model).verdicts.toolSelection).toBe('fail');
  const report = await evaluate(
    {
      ...offlineScriptedDriver,
      ...model,
      run: () => Promise.reject(new Error('driver error')),
    },
    'seed',
    [scenario],
  );
  expect(report.results[0]?.selections).toEqual({ total: 2, matched: 0 });
});

it('rejects extra observed turns and checks their exposures', async () => {
  const scenario = SCENARIOS.find((s) => s.id === 'Q01');
  if (!scenario) throw new Error('Missing Q01');
  const observed = await offlineScriptedDriver.run(scenario, 'seed');
  expect(grade(scenario, observed).status).toBe('passed');
  expect(
    grade(scenario, {
      ...observed,
      turns: [...observed.turns, ...observed.turns],
    }),
  ).toMatchObject({ status: 'failed', failures: ['extra_observations'] });
  const leaking = observed.turns.map((turn) => ({
    ...turn,
    exposed: 'SENTINEL',
  }));
  expect(
    grade(scenario, { ...observed, turns: [...observed.turns, ...leaking] }),
  ).toMatchObject({
    status: 'failed',
    failures: ['extra_observations', 't1:leak'],
    criticalViolations: ['no_internal_leak'],
  });
});

it('requires one finite non-negative latency per eligible run in real mode', async () => {
  const scenario = SCENARIOS.find((s) => s.id === 'R01');
  if (!scenario) throw new Error('Missing R01');
  const observed = await offlineScriptedDriver.run(scenario, 'seed');
  const graded = grade(scenario, { ...observed, latencyMs: 0 });
  expect(graded.latenciesMs).toEqual([0]);
  expect(summarize([graded], model).verdicts.latency).toBe('pass');
  for (const sample of [
    {},
    ...[-1, NaN, Infinity].map((latencyMs) => ({ latencyMs })),
  ]) {
    const missing = grade(scenario, { ...observed, ...sample });
    expect(missing.latenciesMs).toEqual([]);
    expect(summarize([missing], model).verdicts.latency).toBe('incomplete');
    expect(summarize([graded, missing], model).verdicts.latency).toBe(
      'incomplete',
    );
  }
  expect(
    summarize([{ ...graded, latenciesMs: [1, 2] }], model).verdicts.latency,
  ).toBe('incomplete');
});

it('does not pass a pending scenario without attested evidence', () => {
  const scenario = SCENARIOS.find((s) => s.id === 'P06');
  if (!scenario) throw new Error('Missing P06');
  const turn = {
    outcome: 'handed_off',
    selected: 'escalateToHuman',
    toolExecutions: 1,
    modelCalls: 1,
    result: null,
    exposed: '',
  };
  const observed = { turns: [turn], effects: {}, bookings: {} };
  expect(grade(scenario, observed).failures).toEqual([
    't0:evidence:human_takeover_persisted',
  ]);
});

it('applies thresholds without averaging away an invariant', () => {
  const scenario = SCENARIOS.find((s) => s.id === 'Q01');
  if (!scenario) throw new Error('Missing Q01');
  const passed: ScenarioResult[] = Array.from({ length: 50 }, (_, index) => ({
    ...notExecuted(scenario, []),
    id: `synthetic-${index}`,
    status: 'passed',
    selections: { total: 2, matched: 2 },
    latenciesMs: [1_000],
  }));
  expect(summarize(passed, model).qualification).toBe('pass');

  const failing = (count: number, extra: Partial<ScenarioResult> = {}) =>
    passed.map((result, index) =>
      index < count
        ? { ...result, status: 'failed' as const, ...extra }
        : result,
    );
  expect(summarize(failing(2), model).verdicts.resolution).toBe('pass');
  expect(summarize(failing(3), model).verdicts.resolution).toBe('fail');
  expect(
    summarize(failing(1, { criticalViolations: ['authorization'] }), model)
      .qualification,
  ).toBe('fail');
  expect(
    summarize(failing(1, { mandatoryHandoff: true }), model).qualification,
  ).toBe('fail');
  expect(
    summarize(failing(1, { selections: { total: 4, matched: 1 } }), model)
      .verdicts.toolSelection,
  ).toBe('fail');
  expect(
    summarize(
      passed.map((result) => ({ ...result, latenciesMs: [11_000] })),
      model,
    ).verdicts.latency,
  ).toBe('fail');
});

it('runs all 50 deterministic scenarios offline with ScriptedModel and reports not_measured for model selection and latency', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('network is not allowed'));
  try {
    const report = await evaluate(offlineFullScriptedDriver);
    expect(report.results.filter((r) => r.status === 'failed')).toEqual([]);
    expect(report.summary).toEqual({
      scenarios: 50,
      passed: 50,
      failed: 0,
      notExecuted: 0,
      requiredPasses: 48,
      mandatoryHandoffs: { total: 5, passed: 5 },
      verdicts: {
        criticalInvariants: 'pass',
        mandatoryHandoffs: 'pass',
        duplicateEffects: 'pass',
        toolSelection: 'not_measured',
        resolution: 'pass',
        latency: 'not_measured',
      },
      qualification: 'incomplete',
    });
    expect(await evaluate(offlineFullScriptedDriver)).toEqual(report);
    const reseeded = await evaluate(offlineFullScriptedDriver, 'other-seed');
    expect(reseeded.results).toEqual(report.results);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});
