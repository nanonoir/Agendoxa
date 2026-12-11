import { createHash } from 'node:crypto';
import {
  acceptConversationBatch,
  type ConversationBatch,
} from '../../src/modules/agent/contracts/conversation-runtime.js';
import { deriveBatchOperationId } from '../../src/modules/agent/runtime/conversation-graph.js';
import { ScriptedModel } from '../../src/modules/agent/runtime/scripted-model.js';
import {
  computeOperationFingerprint,
  type DraftToolOutcome,
  type MutatingToolName,
  parseToolProposal,
} from '../../src/modules/agent/tools/index.js';
import type { Scenario, Turn } from '../fixtures/agent-evaluation/types.js';
import {
  createWorld,
  IDS,
  type World,
} from '../fixtures/agent-evaluation/world.js';
import type {
  EvaluationDriver,
  Observation,
  TurnObservation,
} from './rubric.js';

type Memory = Record<string, string>;

function seededUuid(...parts: readonly (string | number)[]): string {
  const hex = createHash('sha256').update(parts.join(':')).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function resolve(value: unknown, memory: Memory): unknown {
  if (typeof value === 'string' && value.startsWith('$')) {
    const known = memory[value];
    if (!known) throw new Error(`Unresolved fixture reference ${value}`);
    return known;
  }
  if (Array.isArray(value)) return value.map((v) => resolve(v, memory));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, resolve(v, memory)]),
  );
}

function remember(outcome: DraftToolOutcome | null, memory: Memory): void {
  if (outcome?.kind !== 'ok') return;
  if (outcome.tool === 'createHold') {
    memory.$bookingId = outcome.value.booking.id;
    memory.$confirmationId = outcome.value.confirmationId;
  }
  if (outcome.tool === 'prepareCustomerAction') {
    memory.$confirmationId = outcome.value.confirmationId;
    const late = outcome.value.lateConsequence;
    if (late) memory.$acceptanceId = late.acceptanceId;
  }
}

async function runTurn(
  world: World,
  turn: Turn,
  batch: ConversationBatch,
  memory: Memory,
): Promise<TurnObservation> {
  if (!turn.script) throw new Error('Turn has no script for tool-chain');
  const script =
    turn.script.kind === 'proposal'
      ? {
          kind: 'proposal' as const,
          proposal: resolve(turn.script.proposal, memory),
        }
      : turn.script;
  const proposal =
    script.kind === 'proposal'
      ? (script.proposal as { name: string; arguments: unknown })
      : undefined;

  let supersedeAfterTool = false;
  let current = batch;
  for (const step of turn.arrange ?? []) {
    switch (step.op) {
      case 'authority':
        world.authority.patchConnection(
          batch.context.tenantId,
          batch.context.connectionId,
          step.patch,
        );
        break;
      case 'booking':
        Object.assign(world.env.bookings.get(step.id) ?? {}, step.patch);
        break;
      case 'advanceMinutes':
        world.env.nowMs += step.minutes * 60_000;
        current = {
          ...current,
          deadlineAt: new Date(world.env.nowMs + 30_000).toISOString(),
        };
        break;
      case 'restriction':
        world.env.setRestriction(
          batch.context.tenantId,
          batch.context.requesterId,
          step.kind,
        );
        break;
      case 'expireDeadline':
        current = {
          ...current,
          deadlineAt: new Date(world.env.nowMs - 1_000).toISOString(),
        };
        break;
      case 'supersedeAfterTool':
        supersedeAfterTool = true;
        break;
      case 'seedOperation': {
        if (!proposal) throw new Error('seedOperation needs a proposal');
        const tool = proposal.name as MutatingToolName;
        world.env.seedOperation(
          batch.context.tenantId,
          batch.context.requesterId,
          tool,
          deriveBatchOperationId(current, 0),
          step.state === 'uncertain'
            ? {
                state: 'uncertain',
                inputFingerprint: computeOperationFingerprint(
                  current.context,
                  tool,
                  proposal.arguments,
                ),
              }
            : { state: 'retention_expired' },
        );
      }
    }
  }

  let toolExecutions = 0;
  let seen: DraftToolOutcome | null = null;
  let outcome = 'reply';
  const model = new ScriptedModel(script);
  const accepted = acceptConversationBatch(current);
  // This driver exercises the I1–I7 executor only. Do not bypass the graph's
  // owner-evidence gate just to reuse the old scripted fixtures.
  if (!accepted.ok) outcome = `failed:${accepted.outcome.failure.code}`;
  else if (Date.parse(current.deadlineAt) <= world.env.nowMs)
    outcome = 'failed:timeout';
  else {
    const signal = new AbortController().signal;
    try {
      const modelTurn = await model.interpret(
        { provider: 'fake', model: 'scripted-v1', profile: 'tools' },
        signal,
      );
      if (modelTurn.kind === 'handoff') outcome = 'handed_off';
      if (modelTurn.kind === 'proposal') {
        const parsed = parseToolProposal(modelTurn.proposal);
        if (!parsed.ok) outcome = 'handed_off';
        else {
          toolExecutions++;
          const result = await world.tools.executeProposal(
            parsed.proposal,
            {
              customer: current.context,
              requestId: current.batchId,
              operationId: deriveBatchOperationId(current, 0),
            },
            signal,
          );
          if (
            supersedeAfterTool ||
            (result.kind === 'refused' &&
              [
                'takeover_active',
                'connection_paused',
                'connection_retired',
                'control_superseded',
                'ai_disabled',
              ].includes(result.error.reason ?? ''))
          )
            outcome = 'superseded';
          else if (
            result.kind === 'refused' &&
            [
              'external_dependency',
              'internal',
              'unauthorized',
              'forbidden',
            ].includes(result.error.code)
          )
            outcome = 'failed:unavailable';
          else
            seen =
              result.kind === 'ok'
                ? result
                : {
                    kind: 'refused',
                    tool: parsed.proposal.name,
                    code: result.error.code,
                    ...(result.error.reason
                      ? { reason: result.error.reason }
                      : {}),
                  };
        }
      }
    } catch {
      outcome = 'handed_off';
    }
  }
  remember(seen, memory);
  return {
    outcome,
    selected: proposal?.name ?? 'none',
    toolExecutions,
    modelCalls: model.calls,
    result:
      seen === null
        ? null
        : seen.kind === 'ok'
          ? { kind: 'ok', value: seen.value }
          : {
              kind: 'refused',
              code: seen.code,
              ...(seen.reason !== undefined ? { reason: seen.reason } : {}),
            },
    exposed: JSON.stringify(seen),
  };
}

async function run(scenario: Scenario, seed: string): Promise<Observation> {
  const world = createWorld();
  const memory: Memory = {};
  const batches: ConversationBatch[] = [];
  const turns: TurnObservation[] = [];
  for (const [index, turn] of scenario.turns.entries()) {
    const replay =
      turn.replayOf === undefined ? undefined : batches[turn.replayOf];
    const batch: ConversationBatch = replay ?? {
      version: 1,
      batchId: seededUuid(seed, scenario.id, index),
      deadlineAt: new Date(world.env.nowMs + 30_000).toISOString(),
      messageIds: [IDS.message],
      context: {
        tenantId: IDS.tenant,
        connectionId: IDS[turn.connection ?? 'general'],
        conversationId: IDS.conversation,
        requesterId: IDS[turn.actor ?? 'owner'],
        sourceMessageIds: [IDS.message],
        controlRevision: 'rev-1',
      },
    };
    batches.push(batch);
    turns.push(await runTurn(world, turn, batch, memory));
  }
  const bookings = Object.fromEntries(
    Object.keys(scenario.finalBookings ?? {}).map((key) => [
      key,
      world.env.bookings.get(key.startsWith('$') ? (memory[key] ?? '') : key),
    ]),
  );
  return { turns, effects: { ...world.env.effectCounts }, bookings };
}

export const offlineScriptedDriver: EvaluationDriver = {
  id: 'offline-scripted-i1-i7',
  provides: ['tool-chain'],
  selectionSource: 'scripted',
  latencySource: 'double',
  run,
};
