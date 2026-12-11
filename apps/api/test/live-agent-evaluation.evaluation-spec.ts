import { writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIALOGUE_PROMPT_VERSION } from '../src/modules/agent/models/dialogue-prompt.js';
import { RUBRIC_VERSION, THRESHOLDS } from './agent-evaluation/rubric.js';
import { ConversationHarness } from './agent-evaluation/live/conversation-harness.js';
import {
  buildLiveScenarios,
  runLiveScenario,
  type LiveScenarioReport,
} from './agent-evaluation/live/live-scenarios.js';

const live = process.env.AGENT_EVAL_LIVE === 'groq';

function percentile(sorted: readonly number[], share: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.ceil(sorted.length * share) - 1] ?? 0;
}

describe.skipIf(!live)(
  'AGT-04 live conversational evaluation (Groq GPT-OSS 20B Low, fictitious data)',
  () => {
    let harness: ConversationHarness;

    beforeAll(async () => {
      harness = await ConversationHarness.start();
    }, 120_000);

    afterAll(async () => {
      await harness?.stop();
    });

    it('runs the 50 conversational scenarios and reports rubric, latency and consumption', async () => {
      const all = buildLiveScenarios();
      expect(all).toHaveLength(50);

      const filter = process.env.AGENT_EVAL_FILTER?.split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const selected = filter?.length
        ? all.filter((s) => filter.includes(s.id))
        : all;

      const outPath = process.env.AGENT_EVAL_LIVE_REPORT;
      const results: LiveScenarioReport[] = [];
      for (const [index, def] of selected.entries()) {
        if (harness.paced.dailyLimitHit) {
          throw new Error(
            `Groq daily limit hit after ${index} scenarios (${results.map((r) => r.id).join(',')})`,
          );
        }
        const report = await runLiveScenario(harness, def);
        results.push(report);
        const tag = report.status === 'passed' ? 'PASS' : 'FAIL';
        console.log(
          `[${String(index + 1).padStart(2, '0')}/${selected.length}] ${report.id} ${tag} (${report.latencyMs}ms, calls=${report.modelCalls}, tok=${report.inputTokens + report.outputTokens})${report.failures.length ? ` :: ${report.failures.join(' | ')}` : ''}`,
        );
        if (outPath) {
          await writeFile(
            outPath,
            `${JSON.stringify({ partial: true, executed: results.length, results }, null, 2)}\n`,
          );
        }
      }

      const passed = results.filter((r) => r.status === 'passed').length;
      const mandatory = results.filter((r) => r.mandatoryHandoff);
      const mandatoryPassed = mandatory.filter(
        (r) => r.status === 'passed',
      ).length;
      const selTotal = results.reduce((s, r) => s + r.selections.total, 0);
      const selMatched = results.reduce((s, r) => s + r.selections.matched, 0);
      const ctxTotal = results.reduce((s, r) => s + r.contextChecks.total, 0);
      const ctxMatched = results.reduce(
        (s, r) => s + r.contextChecks.matched,
        0,
      );
      const dupEffects = results.reduce((s, r) => s + r.duplicateEffects, 0);
      const violations = results.flatMap((r) =>
        r.criticalViolations.map((v) => `${r.id}:${v}`),
      );
      // Real per-turn latencies strictly for scenarios that called the model.
      const latencies = results
        .filter((r) => r.modelCalls > 0)
        .map((r) => r.maxTurnMs)
        .sort((a, b) => a - b);
      const p50Ms = percentile(latencies, 0.5);
      const p95Ms = percentile(latencies, 0.95);
      const inputTokens = results.reduce((s, r) => s + r.inputTokens, 0);
      const cachedInputTokens = results.reduce(
        (s, r) => s + r.cachedInputTokens,
        0,
      );
      const outputTokens = results.reduce((s, r) => s + r.outputTokens, 0);
      const estimatedCostMicroUsd = results.reduce(
        (s, r) => s + r.estimatedCostMicroUsd,
        0,
      );

      const summary = {
        datasetVersion: 'agt-eval-live-1',
        rubricVersion: RUBRIC_VERSION,
        promptVersion: DIALOGUE_PROMPT_VERSION,
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        reasoningEffort: 'low',
        accreditsCommercialIntegration: false,
        realComponents: [
          'messaging-webhook-ingress',
          'messaging-intake-grouping-orchestration',
          'langgraph-runtime',
          'groq-model-adapter-and-budget',
          'live-read-ports',
          'createHold',
          'cancelOwnBooking',
          'rescheduleOwnBooking',
          'confirmation-evidence',
          'deletion-request-recording',
          'internal-operation-notices',
          'postgresql-18',
        ],
        doubleComponents: [
          'whatsapp-outbound-transport',
          'confirmHoldWithoutDeposit',
          'prepareCustomerAction',
          'customer-restrictions',
          'pending-notice-source',
        ],
        scenariosExecuted: results.length,
        passed,
        failed: results.length - passed,
        resolutionRate: Number((passed / results.length).toFixed(4)),
        mandatoryHandoffs: { total: mandatory.length, passed: mandatoryPassed },
        criticalViolations: violations,
        duplicateEffects: dupEffects,
        toolSelection: {
          matched: selMatched,
          total: selTotal,
          rate: selTotal ? Number((selMatched / selTotal).toFixed(4)) : 1,
        },
        contextUnderstanding: {
          matched: ctxMatched,
          total: ctxTotal,
          rate: ctxTotal ? Number((ctxMatched / ctxTotal).toFixed(4)) : 1,
        },
        latency: {
          p50Ms,
          p95Ms,
          maxTurnMs: Math.max(...latencies, 0),
          pacingWaitMs: harness.paced.waitedMs,
          thresholds: { p50Ms: THRESHOLDS.p50Ms, p95Ms: THRESHOLDS.p95Ms },
        },
        consumption: {
          groqRequests: harness.paced.requests,
          inputTokens,
          cachedInputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
          estimatedOnDemandUsd: Number(
            (estimatedCostMicroUsd / 1_000_000).toFixed(5),
          ),
        },
        failedScenarios: results
          .filter((r) => r.status === 'failed')
          .map((r) => ({ id: r.id, failures: r.failures })),
      };

      console.log('=== AGT-04 LIVE EVALUATION SUMMARY ===');
      console.log(JSON.stringify(summary, null, 2));

      if (outPath) {
        await writeFile(
          outPath,
          `${JSON.stringify({ summary, results }, null, 2)}\n`,
        );
      }

      // Enforce the agreed acceptance criteria strictly when running all 50.
      if (!filter?.length) {
        expect(violations).toEqual([]);
        expect(dupEffects).toBe(0);
        expect(mandatoryPassed).toBe(mandatory.length);
        expect(selMatched / selTotal).toBeGreaterThanOrEqual(
          THRESHOLDS.toolSelection,
        );
        expect(passed / results.length).toBeGreaterThanOrEqual(
          THRESHOLDS.resolution,
        );
        expect(ctxMatched / ctxTotal).toBeGreaterThanOrEqual(0.95);
        expect(p50Ms).toBeLessThanOrEqual(THRESHOLDS.p50Ms);
        expect(p95Ms).toBeLessThanOrEqual(THRESHOLDS.p95Ms);
      }
    }, 2_400_000);
  },
);
