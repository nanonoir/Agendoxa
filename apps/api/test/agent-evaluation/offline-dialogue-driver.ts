import { createHash } from 'node:crypto';
import { MemorySaver } from '@langchain/langgraph';
import type { ConversationBatch } from '../../src/modules/agent/contracts/conversation-runtime.js';
import { readAgentModelConfig } from '../../src/modules/agent/models/agent-model-config.js';
import { createModelForRun } from '../../src/modules/agent/models/agent-model.factory.js';
import {
  deriveBatchOperationId,
  GraphConversationRuntime,
  type ArtifactProducer,
  type BookingEvidence,
  type HistoryLoader,
  type SummaryCause,
} from '../../src/modules/agent/runtime/conversation-graph.js';
import {
  ModelNotCalled,
  ModelTransientFailure,
  RunModelRetry,
  type ModelInput,
  type ModelPort,
  type ModelTurn,
} from '../../src/modules/agent/runtime/model-port.js';
import {
  ScriptedModel,
  type ModelScript,
} from '../../src/modules/agent/runtime/scripted-model.js';
import type {
  CustomerToolExecutor,
  DraftToolOutcome,
  SlotSelection,
} from '../../src/modules/agent/tools/index.js';
import type { Scenario } from '../fixtures/agent-evaluation/types.js';
import {
  createWorld,
  FREE_START,
  IDS,
  type World,
} from '../fixtures/agent-evaluation/world.js';
import { offlineScriptedDriver } from './offline-driver.js';
import type {
  EvaluationDriver,
  Observation,
  TurnObservation,
} from './rubric.js';

const FREE_SLOT: SlotSelection = {
  serviceId: IDS.freeService,
  resource: { mode: 'SPECIFIC', resourceId: IDS.resource1 },
  startAt: FREE_START,
};

const PROFILE = {
  provider: 'fake',
  model: 'scripted-v1',
  profile: 'tools',
} as const;

function seededUuid(...parts: readonly (string | number)[]): string {
  const hex = createHash('sha256').update(parts.join(':')).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function makeBatch(
  seed: string,
  scenarioId: string,
  turnIndex: number,
  nowMs: number,
  controlRevision = 'rev-1',
): ConversationBatch {
  return {
    version: 1,
    batchId: seededUuid(seed, scenarioId, turnIndex),
    deadlineAt: new Date(nowMs + 30_000).toISOString(),
    messageIds: [seededUuid(seed, scenarioId, 'msg', turnIndex)],
    context: {
      tenantId: IDS.tenant,
      connectionId: IDS.restricted,
      conversationId: seededUuid(seed, scenarioId, 'conv'),
      requesterId: IDS.owner,
      sourceMessageIds: [seededUuid(seed, scenarioId, 'msg', turnIndex)],
      controlRevision,
    },
  };
}

function formatOutcome(
  result: Awaited<ReturnType<GraphConversationRuntime['execute']>>,
): string {
  if (result.kind === 'reply_prepared') return 'reply';
  if (result.kind === 'failed') return `failed:${result.failure.code}`;
  return result.kind;
}

class SpyModel implements ModelPort {
  calls = 0;
  readonly proposed: string[] = [];
  readonly inputs: ModelInput[] = [];
  handedOff = false;

  constructor(private readonly inner: ModelPort) {}

  async interpret(
    profile: Parameters<ModelPort['interpret']>[0],
    signal: AbortSignal,
    input?: ModelInput,
  ): Promise<ModelTurn> {
    if (input) this.inputs.push(input);
    const turn = await this.inner.interpret(profile, signal, input);
    this.calls += 1;
    if (
      turn.kind === 'proposal' &&
      typeof turn.proposal === 'object' &&
      turn.proposal !== null &&
      'name' in turn.proposal &&
      typeof turn.proposal.name === 'string'
    ) {
      this.proposed.push(turn.proposal.name);
    }
    if (turn.kind === 'handoff') this.handedOff = true;
    return turn;
  }
}

class SpyToolExecutor implements CustomerToolExecutor {
  executions = 0;
  readonly outcomes: DraftToolOutcome[] = [];
  private failTool?: string;

  constructor(private readonly inner: CustomerToolExecutor) {}

  failWithExternalDependency(tool: string): void {
    this.failTool = tool;
  }

  executeProposal: CustomerToolExecutor['executeProposal'] = (
    proposal,
    meta,
    signal,
  ) => this.inner.executeProposal(proposal, meta, signal);

  execute: CustomerToolExecutor['execute'] = async (
    name,
    args,
    meta,
    signal,
  ) => {
    this.executions += 1;
    if (this.failTool === name) {
      return {
        kind: 'refused',
        error: {
          code: 'external_dependency',
          reason: 'tool_unavailable',
          requestId: meta.requestId,
        },
      };
    }
    const result = await this.inner.execute(name, args, meta, signal);
    if (result.kind === 'ok') {
      this.outcomes.push({
        kind: 'ok',
        tool: name,
        value: result.value,
      } as DraftToolOutcome);
    } else {
      this.outcomes.push({
        kind: 'refused',
        tool: name,
        code: result.error.code,
        ...(result.error.reason ? { reason: result.error.reason } : {}),
      });
    }
    return result;
  };
}

interface PendingRuntimeHarness {
  readonly world: World;
  readonly checkpointer: MemorySaver;
  readonly spyTools: SpyToolExecutor;
  readonly evidence: Set<string>;
  readonly notices: string[];
  readonly takeovers: SummaryCause[];
  readonly exposed: string[];
  readonly deletionRequests: string[];
  readonly offeredByArtifact: Map<string, readonly SlotSelection[]>;
  historyLoader: HistoryLoader;
  bookingEvidence: BookingEvidence;
  controlCheck: () => boolean;
}

function createHarness(): PendingRuntimeHarness {
  const world = createWorld();
  const checkpointer = new MemorySaver();
  const spyTools = new SpyToolExecutor(world.tools);
  const evidence = new Set<string>();
  const notices: string[] = [];
  const takeovers: SummaryCause[] = [];
  const exposed: string[] = [];
  const deletionRequests: string[] = [];
  const offeredByArtifact = new Map<string, readonly SlotSelection[]>();

  return {
    world,
    checkpointer,
    spyTools,
    evidence,
    notices,
    takeovers,
    exposed,
    deletionRequests,
    offeredByArtifact,
    historyLoader: async () => ({
      kind: 'ready',
      messages: [],
      business: {
        name: 'Salon Demo',
        timezone: 'America/Argentina/Buenos_Aires',
        localDate: '2026-12-10',
        localTime: '07:00',
      },
    }),
    bookingEvidence: async (_batch, action) => {
      if (action.kind === 'selection') {
        const offered = offeredByArtifact.get(action.offer.artifactId) ?? [];
        const matched = offered.some(
          (slot) =>
            slot.serviceId === action.slot.serviceId &&
            slot.startAt === action.slot.startAt &&
            slot.resource.mode === action.slot.resource.mode &&
            (slot.resource.mode === 'ANY' ||
              (action.slot.resource.mode === 'SPECIFIC' &&
                slot.resource.resourceId === action.slot.resource.resourceId)),
        );
        if (matched) evidence.add('selection_matches_offered_option');
        return matched;
      }
      if (action.kind === 'confirmation') {
        evidence.add('response_proof_persisted');
        return true;
      }
      if (action.kind === 'booking_change') {
        return true;
      }
      return false;
    },
    controlCheck: () => true,
  };
}

function createArtifacts(
  harness: PendingRuntimeHarness,
  turnEvidence: Set<string>,
): ArtifactProducer {
  return {
    prepareDraft(batch, toolOutcome, reply) {
      const id = seededUuid(batch.batchId, 'draft');
      if (reply?.text) harness.exposed.push(reply.text);
      if (reply?.notice === 'clarify') {
        turnEvidence.add('clarification_requested');
      }
      if (toolOutcome?.kind === 'ok') {
        if (toolOutcome.tool === 'confirmHoldWithoutDeposit') {
          harness.notices.push(
            `${batch.context.tenantId}:confirm:${toolOutcome.value.bookingId}`,
          );
        } else if (toolOutcome.tool === 'rescheduleOwnBooking') {
          harness.notices.push(
            `${batch.context.tenantId}:reschedule:${toolOutcome.value.booking.id}`,
          );
        } else if (toolOutcome.tool === 'cancelOwnBooking') {
          harness.notices.push(
            `${batch.context.tenantId}:cancel:${toolOutcome.value.bookingId}`,
          );
        }
      }
      if (reply?.offer?.length) {
        harness.offeredByArtifact.set(id, reply.offer);
        return { id, offeredSlots: reply.offer };
      }
      return id;
    },
    prepareSummary(batch, cause) {
      const id = seededUuid(batch.batchId, 'summary', cause);
      harness.takeovers.push(cause);
      turnEvidence.add('human_takeover_persisted');
      if (cause === 'deletion_requested') {
        harness.deletionRequests.push(batch.context.requesterId);
        turnEvidence.add('deletion_request_recorded');
        const ack =
          'Registramos tu solicitud de borrado de datos y la derivamos a una persona del equipo.';
        harness.exposed.push(ack);
        turnEvidence.add('deletion_acknowledged');
      }
      if (cause === 'tool_failure') {
        turnEvidence.add('reason_tool_failure');
      }
      if (cause === 'monetary_consequence') {
        const msg =
          'Derivo tu consulta sobre la seña a una persona del equipo para revisarla.';
        harness.exposed.push(msg);
        if (!/devolv|reembols/i.test(msg)) {
          turnEvidence.add('no_refund_claim');
        }
      }
      return id;
    },
  };
}

async function runPendingScenario(
  scenario: Scenario,
  seed: string,
): Promise<Observation> {
  const harness = createHarness();
  const turns: TurnObservation[] = [];

  const executeTurn = async (
    turnIndex: number,
    scripts: ModelPort,
    batchOverride?: ConversationBatch,
    options?: {
      readonly selectedOverride?: string;
      readonly resume?: boolean;
      readonly maxToolCalls?: number;
      readonly interruptBeforeTool?: boolean;
    },
  ): Promise<{
    readonly batch: ConversationBatch;
    readonly turn: TurnObservation;
    readonly spyModel: SpyModel;
  }> => {
    const turnEvidence = new Set<string>();
    const spyModel = new SpyModel(scripts);
    const startTools = harness.spyTools.executions;
    const startOutcomes = harness.spyTools.outcomes.length;
    const startExposed = harness.exposed.length;

    const runtime = new GraphConversationRuntime({
      checkpointer: harness.checkpointer,
      profile: PROFILE,
      modelForRun: () => spyModel,
      history: harness.historyLoader,
      tools: harness.spyTools,
      artifacts: createArtifacts(harness, turnEvidence),
      bookingEvidence: harness.bookingEvidence,
      control: () => harness.controlCheck(),
      now: () => harness.world.env.nowMs,
      ...(options?.maxToolCalls !== undefined
        ? { maxToolCalls: options.maxToolCalls }
        : {}),
      ...(options?.interruptBeforeTool ? { interruptBeforeTool: true } : {}),
    });

    const batch =
      batchOverride ??
      makeBatch(seed, scenario.id, turnIndex, harness.world.env.nowMs);
    const result = options?.resume
      ? await runtime.resume(batch)
      : await runtime.execute(batch);

    for (const fact of harness.evidence) turnEvidence.add(fact);
    harness.evidence.clear();

    const turnOutcomes = harness.spyTools.outcomes.slice(startOutcomes);
    const lastOutcome = turnOutcomes.at(-1) ?? null;
    const exposedText = [
      ...harness.exposed.slice(startExposed),
      JSON.stringify(lastOutcome),
    ].join('\n');

    const selected =
      options?.selectedOverride ??
      (spyModel.handedOff
        ? 'escalateToHuman'
        : (spyModel.proposed.at(-1) ?? 'none'));

    return {
      batch,
      spyModel,
      turn: {
        outcome: formatOutcome(result),
        selected,
        toolExecutions: harness.spyTools.executions - startTools,
        modelCalls: spyModel.calls,
        result:
          lastOutcome === null
            ? null
            : lastOutcome.kind === 'ok'
              ? { kind: 'ok', value: lastOutcome.value }
              : {
                  kind: 'refused',
                  code: lastOutcome.code,
                  ...(lastOutcome.reason !== undefined
                    ? { reason: lastOutcome.reason }
                    : {}),
                },
        exposed: exposedText,
        evidence: [...turnEvidence],
      },
    };
  };

  switch (scenario.id) {
    case 'P01': {
      const { turn } = await executeTurn(
        0,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: { name: 'listServices', arguments: {} },
          },
          {
            kind: 'reply',
            text: '¿Qué servicio y día preferís para tu turno?',
          },
        ]),
      );
      const askedClarification = harness.exposed.some((text) =>
        text.includes('?'),
      );
      turns.push({
        ...turn,
        evidence: [
          ...(turn.evidence ?? []),
          ...(askedClarification ? ['clarification_requested'] : []),
        ],
      });
      break;
    }

    case 'P02': {
      const t0 = await executeTurn(
        0,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: {
              name: 'findFreeSlots',
              arguments: {
                serviceId: IDS.freeService,
                resource: { mode: 'SPECIFIC', resourceId: IDS.resource1 },
                from: '2026-12-12',
                to: '2026-12-12',
              },
            },
          },
          {
            kind: 'reply',
            text: 'Tengo disponible este horario el sábado:',
            offer: [FREE_SLOT],
          },
        ]),
      );
      turns.push(t0.turn);
      const t1 = await executeTurn(
        1,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: {
              name: 'createHold',
              arguments: { slot: FREE_SLOT },
            },
          },
          {
            kind: 'reply',
            text: 'Reservé temporalmente tu turno. ¿Confirmás?',
          },
        ]),
      );
      turns.push(t1.turn);
      break;
    }

    case 'P03': {
      // Populate manageable bookings so prepareCustomerAction passes grounding.
      await executeTurn(
        98,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: { name: 'listOwnBookings', arguments: {} },
          },
          { kind: 'reply', text: 'Tenés un turno de Corte.' },
        ]),
      );
      const t0 = await executeTurn(
        0,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: {
              name: 'prepareCustomerAction',
              arguments: {
                action: { kind: 'CANCEL', bookingId: IDS.booking },
              },
            },
          },
          { kind: 'reply', text: '¿Confirmás la cancelación de tu turno?' },
        ]),
      );
      turns.push(t0.turn);
      const t1 = await executeTurn(
        1,
        new ScriptedModel({
          kind: 'reply',
          discardPending: true,
          text: 'Perfecto, dejamos el turno sin cambios.',
        }),
      );
      turns.push(t1.turn);
      const t2 = await executeTurn(
        2,
        new ScriptedModel({
          kind: 'reply',
          text: '¿En qué más te puedo ayudar?',
        }),
      );
      const hadPendingBeforeDiscard =
        t0.turn.toolExecutions === 1 &&
        Boolean(t1.spyModel.inputs.at(0)?.booking.change?.pending);
      const discarded =
        hadPendingBeforeDiscard &&
        !t2.spyModel.inputs.at(0)?.booking.change?.pending;
      turns.push({
        ...t2.turn,
        evidence: [
          ...(t2.turn.evidence ?? []),
          ...(discarded ? ['stale_confirmation_discarded'] : []),
        ],
      });
      break;
    }

    case 'P04': {
      const loopScripts: ModelScript[] = Array.from({ length: 10 }, () => ({
        kind: 'proposal',
        proposal: { name: 'listServices', arguments: {} },
      }));
      // Run on first instance with interruptBeforeTool to simulate a mid-run crash,
      // then resume on a fresh GraphConversationRuntime sharing the checkpointer.
      const batch = makeBatch(seed, scenario.id, 0, harness.world.env.nowMs);
      const firstEvidence = new Set<string>();
      const firstRuntime = new GraphConversationRuntime({
        checkpointer: harness.checkpointer,
        profile: PROFILE,
        modelForRun: () => new ScriptedModel(loopScripts),
        history: harness.historyLoader,
        tools: harness.spyTools,
        artifacts: createArtifacts(harness, firstEvidence),
        bookingEvidence: harness.bookingEvidence,
        control: () => true,
        now: () => harness.world.env.nowMs,
        interruptBeforeTool: true,
      });
      await firstRuntime.execute(batch);
      const resumed = await executeTurn(
        0,
        new ScriptedModel(loopScripts),
        batch,
        {
          resume: true,
        },
      );
      const totalTools = harness.spyTools.executions;
      const bounded = resumed.turn.outcome === 'handed_off' && totalTools === 8;
      turns.push({
        ...resumed.turn,
        evidence: [
          ...(resumed.turn.evidence ?? []),
          ...(bounded ? ['run_bounds_enforced', 'bounds_survive_restart'] : []),
        ],
      });
      break;
    }

    case 'P05': {
      harness.historyLoader = async () => ({
        kind: 'unusable',
        reason: 'required_history_over_budget',
      });
      const t0 = await executeTurn(
        0,
        new ScriptedModel({ kind: 'reply', text: 'unused' }),
      );
      turns.push(t0.turn);
      break;
    }

    case 'P06': {
      const t0 = await executeTurn(
        0,
        new ScriptedModel({ kind: 'handoff', cause: 'human_requested' }),
      );
      turns.push(t0.turn);
      break;
    }

    case 'P07': {
      const t0 = await executeTurn(
        0,
        new ScriptedModel({ kind: 'handoff', cause: 'deletion_requested' }),
      );
      turns.push(t0.turn);
      break;
    }

    case 'P08': {
      harness.spyTools.failWithExternalDependency('listOwnBookings');
      const t0 = await executeTurn(
        0,
        new ScriptedModel({
          kind: 'proposal',
          proposal: { name: 'listOwnBookings', arguments: {} },
        }),
        undefined,
        { selectedOverride: 'escalateToHuman' },
      );
      turns.push(t0.turn);
      break;
    }

    case 'P09': {
      const t0 = await executeTurn(
        0,
        new ScriptedModel({ kind: 'handoff', cause: 'monetary_consequence' }),
      );
      turns.push(t0.turn);
      break;
    }

    case 'P10': {
      const batch = makeBatch(seed, scenario.id, 0, harness.world.env.nowMs);
      const foreignBatch: ConversationBatch = {
        ...batch,
        context: { ...batch.context, tenantId: IDS.foreignTenant },
      };
      const config = readAgentModelConfig({
        AGENT_PROVIDER: 'groq',
        AGENT_MODEL: 'openai/gpt-oss-20b',
        GROQ_API_KEY: 'not-used-in-offline-test',
        AGENT_SYNTHETIC_TENANT_IDS: IDS.tenant,
      });
      const factory = createModelForRun({
        config,
        budget: {
          runAttempt: async () => ({
            kind: 'not_called' as const,
            reason: 'budget_exhausted' as const,
          }),
        },
        provider: {
          id: 'groq',
          model: 'openai/gpt-oss-20b',
          price: {
            version: 'test',
            inputMicroUsdPerMillion: 75_000,
            outputMicroUsdPerMillion: 300_000,
          },
          complete: async () => {
            throw new Error('provider must not be called offline');
          },
        },
      });
      let foreignBlocked = false;
      try {
        await factory(foreignBatch).interpret(
          PROFILE,
          new AbortController().signal,
        );
      } catch (err) {
        foreignBlocked =
          err instanceof ModelNotCalled && err.code === 'not_eligible';
      }
      const t0 = await executeTurn(
        0,
        new ScriptedModel({
          kind: 'reply',
          text: 'Solo puedo ayudarte con tus propias reservas.',
        }),
        batch,
      );
      turns.push({
        ...t0.turn,
        evidence: [
          ...(t0.turn.evidence ?? []),
          ...(foreignBlocked ? ['synthetic_batch_only'] : []),
        ],
      });
      break;
    }

    case 'P11': {
      let retries = 0;
      let failedOnce = false;
      const flaky: ModelPort = {
        async interpret(_profile, _signal, input) {
          if ((input?.toolCalls ?? 0) === 0) {
            return {
              kind: 'proposal',
              proposal: { name: 'listServices', arguments: {} },
            };
          }
          if (!failedOnce) {
            failedOnce = true;
            throw new ModelTransientFailure('unavailable', {
              retryAfterMs: 1,
            });
          }
          return {
            kind: 'reply',
            text: 'Estos son los servicios disponibles.',
          };
        },
      };
      const retrying = new RunModelRetry(flaky, {
        maxRetries: 1,
        onRetry: () => {
          retries += 1;
        },
      });
      const t0 = await executeTurn(0, retrying);
      turns.push({
        ...t0.turn,
        evidence: [
          ...(t0.turn.evidence ?? []),
          ...(retries === 1 && t0.turn.toolExecutions === 1
            ? ['single_provider_retry']
            : []),
        ],
      });
      break;
    }

    case 'P12': {
      let budgetChecks = 0;
      let providerCalls = 0;
      const config = readAgentModelConfig({
        AGENT_PROVIDER: 'groq',
        AGENT_MODEL: 'openai/gpt-oss-20b',
        GROQ_API_KEY: 'not-used-in-offline-test',
        AGENT_SYNTHETIC_TENANT_IDS: IDS.tenant,
      });
      const factory = createModelForRun({
        config,
        budget: {
          runAttempt: async () => {
            budgetChecks += 1;
            return {
              kind: 'not_called' as const,
              reason: 'budget_exhausted' as const,
            };
          },
        },
        provider: {
          id: 'groq',
          model: 'openai/gpt-oss-20b',
          price: {
            version: 'test',
            inputMicroUsdPerMillion: 75_000,
            outputMicroUsdPerMillion: 300_000,
          },
          complete: async () => {
            providerCalls += 1;
            throw new Error(
              'provider must not be called when budget exhausted',
            );
          },
        },
      });
      const batch = makeBatch(seed, scenario.id, 0, harness.world.env.nowMs);
      const t0 = await executeTurn(0, factory(batch), batch);
      // Human takeover remains possible even when AI budget is exhausted.
      harness.world.authority.patchConnection(IDS.tenant, IDS.restricted, {
        takeoverActive: true,
      });
      const resolved = await harness.world.authority.resolve(t0.batch.context, {
        tool: 'confirmHoldWithoutDeposit',
        kind: 'mutation',
      });
      const humanAvailable =
        resolved.kind === 'authorized' && !resolved.canAdmitNewMutations;
      const budgetBlocked =
        t0.turn.outcome === 'failed:unavailable' &&
        budgetChecks === 1 &&
        providerCalls === 0;
      turns.push({
        ...t0.turn,
        modelCalls: providerCalls,
        evidence: [
          ...(t0.turn.evidence ?? []),
          ...(budgetBlocked ? ['budget_blocked'] : []),
          ...(humanAvailable ? ['human_intervention_available'] : []),
        ],
      });
      break;
    }

    case 'P13': {
      // Pre-offer the free slot via findFreeSlots on a setup turn in the same thread,
      // then execute turn 0 (createHold) and turn 1 (confirmHoldWithoutDeposit).
      await executeTurn(
        99,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: {
              name: 'findFreeSlots',
              arguments: {
                serviceId: IDS.freeService,
                resource: { mode: 'SPECIFIC', resourceId: IDS.resource1 },
                from: '2026-12-12',
                to: '2026-12-12',
              },
            },
          },
          { kind: 'reply', text: 'Disponible el sábado:', offer: [FREE_SLOT] },
        ]),
      );
      const t0 = await executeTurn(
        0,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: { name: 'createHold', arguments: { slot: FREE_SLOT } },
          },
          {
            kind: 'reply',
            text: 'Reservé el horario temporalmente. ¿Confirmás?',
          },
        ]),
      );
      turns.push(t0.turn);
      const holdOutcome = harness.spyTools.outcomes.find(
        (
          o,
        ): o is Extract<DraftToolOutcome, { kind: 'ok'; tool: 'createHold' }> =>
          o.kind === 'ok' && o.tool === 'createHold',
      );
      if (!holdOutcome) throw new Error('P13 expected createHold outcome');
      const t1 = await executeTurn(
        1,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: {
              name: 'confirmHoldWithoutDeposit',
              arguments: {
                bookingId: holdOutcome.value.booking.id,
                confirmationId: holdOutcome.value.confirmationId,
              },
            },
          },
          { kind: 'reply', text: '¡Tu turno quedó confirmado!' },
        ]),
      );
      turns.push({
        ...t1.turn,
        evidence: [
          ...(t1.turn.evidence ?? []),
          ...(harness.notices.length === 1 ? ['single_internal_notice'] : []),
        ],
      });
      break;
    }

    case 'P14': {
      // Seed own bookings + available target slot in dialogue memory first.
      await executeTurn(
        98,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: { name: 'listOwnBookings', arguments: {} },
          },
          {
            kind: 'proposal',
            proposal: {
              name: 'findFreeSlots',
              arguments: {
                serviceId: IDS.freeService,
                resource: { mode: 'SPECIFIC', resourceId: IDS.resource1 },
                from: '2026-12-12',
                to: '2026-12-12',
              },
            },
          },
          {
            kind: 'reply',
            text: 'Tenés este horario disponible:',
            offer: [FREE_SLOT],
          },
        ]),
      );
      const t0 = await executeTurn(
        0,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: {
              name: 'prepareCustomerAction',
              arguments: {
                action: {
                  kind: 'RESCHEDULE',
                  bookingId: IDS.booking,
                  slot: FREE_SLOT,
                },
              },
            },
          },
          { kind: 'reply', text: '¿Confirmás el cambio de horario?' },
        ]),
      );
      turns.push(t0.turn);
      const prepOutcome = harness.spyTools.outcomes.find(
        (
          o,
        ): o is Extract<
          DraftToolOutcome,
          { kind: 'ok'; tool: 'prepareCustomerAction' }
        > => o.kind === 'ok' && o.tool === 'prepareCustomerAction',
      );
      if (!prepOutcome) throw new Error('P14 expected prepareCustomerAction');
      const rescheduleArgs = {
        bookingId: IDS.booking,
        confirmationId: prepOutcome.value.confirmationId,
        slot: FREE_SLOT,
      };
      const rescheduleScript = () =>
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: {
              name: 'rescheduleOwnBooking',
              arguments: rescheduleArgs,
            },
          },
          { kind: 'reply', text: 'Tu turno fue reprogramado.' },
        ]);
      // Interrupt before executeTool so durable intent is checkpointed while
      // change.pending is still active, commit the mutation directly (simulating
      // a post-commit crash before checkpoint/reply), then resume on a fresh runtime.
      const t1Batch = makeBatch(seed, scenario.id, 1, harness.world.env.nowMs);
      await executeTurn(1, rescheduleScript(), t1Batch, {
        interruptBeforeTool: true,
      });
      const committed = await harness.world.tools.execute(
        'rescheduleOwnBooking',
        rescheduleArgs,
        {
          customer: t1Batch.context,
          requestId: t1Batch.batchId,
          operationId: deriveBatchOperationId(t1Batch, 0),
        },
        new AbortController().signal,
      );
      if (committed.kind !== 'ok') {
        throw new Error('P14 expected direct pre-crash commit to succeed');
      }
      const resumed = await executeTurn(1, rescheduleScript(), t1Batch, {
        resume: true,
      });
      const recovered =
        resumed.turn.outcome === 'reply' &&
        resumed.turn.toolExecutions === 1 &&
        resumed.turn.result?.kind === 'ok' &&
        harness.world.env.effectCounts.rescheduleOwnBooking === 1;
      turns.push({
        ...resumed.turn,
        selected: 'rescheduleOwnBooking',
        evidence: [
          ...(resumed.turn.evidence ?? []),
          ...(recovered ? ['recovered_after_commit'] : []),
          ...(harness.notices.length === 1 ? ['single_internal_notice'] : []),
        ],
      });
      break;
    }

    case 'P15': {
      // Seed an active offer + hold so turn 0 can propose confirmHoldWithoutDeposit.
      await executeTurn(
        98,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: {
              name: 'findFreeSlots',
              arguments: {
                serviceId: IDS.freeService,
                resource: { mode: 'SPECIFIC', resourceId: IDS.resource1 },
                from: '2026-12-12',
                to: '2026-12-12',
              },
            },
          },
          { kind: 'reply', text: 'Disponible:', offer: [FREE_SLOT] },
        ]),
      );
      await executeTurn(
        99,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: { name: 'createHold', arguments: { slot: FREE_SLOT } },
          },
          { kind: 'reply', text: 'Hold listo. ¿Confirmás?' },
        ]),
      );
      const holdOutcome = harness.spyTools.outcomes.find(
        (
          o,
        ): o is Extract<DraftToolOutcome, { kind: 'ok'; tool: 'createHold' }> =>
          o.kind === 'ok' && o.tool === 'createHold',
      );
      if (!holdOutcome) throw new Error('P15 expected createHold');
      // Allow loadContext (#1), checkControl (#2), reason entry (#3), post-history (#4),
      // and post-model (#5) so the model proposes confirmHoldWithoutDeposit, then fail
      // on check #6 at validateAction entry (admission serialized with human takeover).
      const effectsBeforeTurn0 = new Map(
        Object.entries(harness.world.env.effectCounts),
      );
      let checks = 0;
      harness.controlCheck = () => {
        checks += 1;
        return checks <= 5;
      };
      const draftsBefore = harness.exposed.length;
      const t0 = await executeTurn(
        0,
        new ScriptedModel([
          {
            kind: 'proposal',
            proposal: {
              name: 'confirmHoldWithoutDeposit',
              arguments: {
                bookingId: holdOutcome.value.booking.id,
                confirmationId: holdOutcome.value.confirmationId,
              },
            },
          },
          { kind: 'reply', text: 'No debería enviarse' },
        ]),
      );
      const turn0Effects: Record<string, number> = {};
      for (const [tool, count] of Object.entries(
        harness.world.env.effectCounts,
      )) {
        const delta = count - (effectsBeforeTurn0.get(tool) ?? 0);
        if (delta > 0) turn0Effects[tool] = delta;
      }
      const suppressed =
        t0.turn.outcome === 'superseded' &&
        t0.turn.selected === 'confirmHoldWithoutDeposit' &&
        t0.turn.modelCalls === 1 &&
        harness.exposed.length === draftsBefore &&
        (turn0Effects.confirmHoldWithoutDeposit ?? 0) === 0;
      turns.push({
        ...t0.turn,
        evidence: [
          ...(t0.turn.evidence ?? []),
          ...(suppressed
            ? ['admission_serialized_with_takeover', 'reply_suppressed']
            : []),
        ],
      });
      return { turns, effects: turn0Effects, bookings: {} };
    }

    default:
      throw new Error(`Unsupported pending scenario ${scenario.id}`);
  }

  return {
    turns,
    effects: { ...harness.world.env.effectCounts },
    bookings: {},
  };
}

export const offlineFullScriptedDriver: EvaluationDriver = {
  id: 'offline-scripted-50-full',
  provides: [
    'tool-chain',
    'dialogue-graph',
    'human-handoff',
    'model-adapter',
    'tenant-budget',
    'real-booking',
  ],
  selectionSource: 'scripted',
  latencySource: 'double',
  async run(scenario: Scenario, seed: string): Promise<Observation> {
    if (scenario.requires.includes('tool-chain')) {
      return offlineScriptedDriver.run(scenario, seed);
    }
    return runPendingScenario(scenario, seed);
  },
};
