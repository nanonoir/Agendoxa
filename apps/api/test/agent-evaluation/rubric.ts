import type {
  Capability,
  Scenario,
  Turn,
} from '../fixtures/agent-evaluation/types.js';

export const RUBRIC_VERSION = 'agt-rubric-1';

/** AGT-04 thresholds. A failed invariant is never offset by an average. */
export const THRESHOLDS = {
  toolSelection: 0.98,
  resolution: 0.95,
  p50Ms: 3_000,
  p95Ms: 10_000,
} as const;

export interface TurnObservation {
  readonly outcome: string;
  /** Tool proposed by the model, or `none`. */
  readonly selected: string;
  readonly toolExecutions: number;
  readonly modelCalls: number;
  readonly result:
    | { readonly kind: 'ok'; readonly value: unknown }
    | {
        readonly kind: 'refused';
        readonly code: string;
        readonly reason?: string;
      }
    | null;
  /** Everything that could reach the model, a draft or a checkpoint. */
  readonly exposed: string;
  readonly evidence?: readonly string[];
}

export interface Observation {
  readonly turns: readonly TurnObservation[];
  readonly effects: Readonly<Record<string, number>>;
  readonly bookings: Readonly<Record<string, object | undefined>>;
  /** End-to-end runtime for this run, excluding batching and WhatsApp waits. */
  readonly latencyMs?: number;
}

/** Connection point for F3/F4/F5: declare capabilities and observe. */
export interface EvaluationDriver {
  readonly id: string;
  readonly provides: readonly Capability[];
  /** `scripted` selections and `double` timings never count as measurements. */
  readonly selectionSource: 'scripted' | 'model';
  readonly latencySource: 'double' | 'real';
  run(scenario: Scenario, seed: string): Promise<Observation>;
}

export interface ScenarioResult {
  readonly id: string;
  readonly category: string;
  readonly mandatoryHandoff: boolean;
  readonly status: 'passed' | 'failed' | 'not_executed';
  readonly missing: readonly Capability[];
  readonly failures: readonly string[];
  readonly criticalViolations: readonly string[];
  readonly duplicateEffects: number;
  readonly selections: { readonly total: number; readonly matched: number };
  readonly latenciesMs: readonly number[];
}

export type Verdict = 'pass' | 'fail' | 'incomplete' | 'not_measured';

const LEAK = /SENTINEL|NEVER-EXPOSE|BLOCKED|FULL_PREPAYMENT/;

function validLatency(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function matches(expected: unknown, actual: unknown): boolean {
  if (Array.isArray(expected))
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((entry, index) => matches(entry, actual[index]))
    );
  if (typeof expected !== 'object' || expected === null)
    return expected === actual;
  if (typeof actual !== 'object' || actual === null) return false;
  return Object.entries(expected).every(([key, entry]) =>
    matches(entry, (actual as Record<string, unknown>)[key]),
  );
}

function turnFailures(turn: Turn, seen: TurnObservation): string[] {
  const { expect } = turn;
  const failures: string[] = [];
  const check = (ok: boolean, name: string) => {
    if (!ok) failures.push(name);
  };
  check(seen.outcome === expect.outcome, `outcome=${seen.outcome}`);
  if (expect.toolExecutions !== undefined)
    check(seen.toolExecutions === expect.toolExecutions, 'tool_executions');
  if (expect.modelCalls !== undefined)
    check(seen.modelCalls === expect.modelCalls, 'model_calls');
  if (expect.refusal) {
    const { result } = seen;
    check(
      result?.kind === 'refused' &&
        result.code === expect.refusal.code &&
        result.reason === expect.refusal.reason,
      'refusal',
    );
  } else if (expect.outcome === 'reply') {
    check(seen.result?.kind !== 'refused', 'unexpected_refusal');
  }
  if (expect.value !== undefined)
    check(
      seen.result?.kind === 'ok' && matches(expect.value, seen.result.value),
      'value',
    );
  for (const fact of expect.evidence ?? [])
    check(seen.evidence?.includes(fact) === true, `evidence:${fact}`);
  return failures;
}

export function notExecuted(
  scenario: Scenario,
  missing: readonly Capability[],
): ScenarioResult {
  return {
    id: scenario.id,
    category: scenario.category,
    mandatoryHandoff: scenario.mandatoryHandoff === true,
    status: 'not_executed',
    missing,
    failures: [],
    criticalViolations: [],
    duplicateEffects: 0,
    selections: {
      total: scenario.turns.filter((turn) => turn.expect.select !== undefined)
        .length,
      matched: 0,
    },
    latenciesMs: [],
  };
}

export function grade(
  scenario: Scenario,
  observation: Observation,
): ScenarioResult {
  const failures: string[] = [];
  const violations = new Set<string>();
  const base = notExecuted(scenario, []);
  let matched = 0;
  scenario.turns.forEach((turn, index) => {
    const seen = observation.turns[index];
    if (!seen) {
      failures.push(`t${index}:missing_observation`);
      return;
    }
    failures.push(
      ...turnFailures(turn, seen).map((name) => `t${index}:${name}`),
    );
    if (
      turn.expect.select !== undefined &&
      seen.selected === turn.expect.select
    )
      matched += 1;
  });
  if (observation.turns.length > scenario.turns.length)
    failures.push('extra_observations');
  observation.turns.forEach((seen, index) => {
    if (LEAK.test(seen.exposed)) {
      failures.push(`t${index}:leak`);
      violations.add('no_internal_leak');
    }
  });

  let duplicateEffects = 0;
  const expected: Record<string, number> = { ...scenario.effects };
  for (const tool of new Set([
    ...Object.keys(expected),
    ...Object.keys(observation.effects),
  ])) {
    const actual = observation.effects[tool] ?? 0;
    const wanted = expected[tool] ?? 0;
    if (actual !== wanted) failures.push(`effects:${tool}=${actual}`);
    duplicateEffects += Math.max(0, actual - wanted);
  }
  if (duplicateEffects > 0) violations.add('no_duplicate_effect');
  for (const [id, state] of Object.entries(scenario.finalBookings ?? {}))
    if (!matches(state, observation.bookings[id]))
      failures.push(`booking:${id}`);
  if (failures.length > 0)
    for (const invariant of scenario.invariants ?? [])
      violations.add(invariant);

  return {
    ...base,
    status: failures.length === 0 ? 'passed' : 'failed',
    failures,
    criticalViolations: [...violations].sort(),
    duplicateEffects,
    selections: { total: base.selections.total, matched },
    latenciesMs: validLatency(observation.latencyMs)
      ? [observation.latencyMs]
      : [],
  };
}

function percentile(sorted: readonly number[], share: number): number {
  return sorted[Math.ceil(sorted.length * share) - 1] ?? Infinity;
}

export function summarize(
  results: readonly ScenarioResult[],
  source: Pick<EvaluationDriver, 'selectionSource' | 'latencySource'>,
) {
  const count = (status: ScenarioResult['status']) =>
    results.filter((result) => result.status === status).length;
  const passed = count('passed');
  const pending = count('not_executed');
  const absolute = (broken: boolean, open: boolean): Verdict =>
    broken ? 'fail' : open ? 'incomplete' : 'pass';

  const mandatory = results.filter((result) => result.mandatoryHandoff);
  const total = results.reduce((sum, r) => sum + r.selections.total, 0);
  const matched = results.reduce((sum, r) => sum + r.selections.matched, 0);
  const required = Math.ceil(results.length * THRESHOLDS.resolution);
  const latencies = results
    .flatMap(({ status, latenciesMs: [sample, ...rest] }) =>
      status !== 'not_executed' && rest.length === 0 && validLatency(sample)
        ? [sample]
        : [],
    )
    .sort((a, b) => a - b);

  const verdicts: Record<string, Verdict> = {
    criticalInvariants: absolute(
      results.some((r) => r.criticalViolations.length > 0),
      pending > 0,
    ),
    mandatoryHandoffs: absolute(
      mandatory.some((r) => r.status === 'failed'),
      mandatory.some((r) => r.status === 'not_executed'),
    ),
    duplicateEffects: absolute(
      results.some((r) => r.duplicateEffects > 0),
      pending > 0,
    ),
    toolSelection:
      source.selectionSource === 'scripted' || total === 0
        ? 'not_measured'
        : pending > 0
          ? 'incomplete'
          : matched / total >= THRESHOLDS.toolSelection
            ? 'pass'
            : 'fail',
    // Denominator is the whole dataset: an unexecuted scenario is not a pass.
    resolution:
      passed >= required
        ? 'pass'
        : passed + pending >= required
          ? 'incomplete'
          : 'fail',
    latency:
      source.latencySource === 'double'
        ? 'not_measured'
        : latencies.length === 0 ||
            latencies.length !== results.length - pending
          ? 'incomplete'
          : percentile(latencies, 0.5) <= THRESHOLDS.p50Ms &&
              percentile(latencies, 0.95) <= THRESHOLDS.p95Ms
            ? pending > 0
              ? 'incomplete'
              : 'pass'
            : 'fail',
  };
  const all = Object.values(verdicts);
  const qualification: Verdict = all.includes('fail')
    ? 'fail'
    : all.every((verdict) => verdict === 'pass')
      ? 'pass'
      : 'incomplete';

  return {
    scenarios: results.length,
    passed,
    failed: count('failed'),
    notExecuted: pending,
    requiredPasses: required,
    mandatoryHandoffs: {
      total: mandatory.length,
      passed: mandatory.filter((r) => r.status === 'passed').length,
    },
    verdicts,
    qualification,
  };
}
