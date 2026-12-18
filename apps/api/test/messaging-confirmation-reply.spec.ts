import type { TransactionScope } from '../src/platform/transactions/transaction-runner.js';
import type {
  ConfirmationBatchMessage,
  ConfirmationChallenge,
  ConfirmationChallengeDelivery,
} from '../src/modules/messaging/application/ports/confirmation-reply.ports.js';
import { ConfirmationReplyService } from '../src/modules/messaging/application/use-cases/confirmation-reply.service.js';
import type {
  ConfirmationReplyRefusal,
  ConfirmationReplyRequest,
} from '../src/modules/messaging/contracts/confirmation-reply.js';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (minute: number) => new Date(Date.UTC(2026, 11, 10, 12, minute));
const owner = {
  tenantId: id(1),
  connectionId: id(2),
  conversationId: id(3),
};
const request: ConfirmationReplyRequest = {
  ...owner,
  requesterId: id(4),
  batchId: id(5),
  challengeId: id(6),
  command: 'cancelOwnBooking',
};

function world() {
  const challenge: ConfirmationChallenge = {
    ...owner,
    requesterId: id(4),
    challengeId: id(6),
    batchId: id(11),
    action: { command: 'cancelOwnBooking', bookingId: id(7) },
    termsFingerprint: 'terms-v1',
    presentedText: '¿Cancelamos tu turno?',
    dispatchId: id(8),
    expiresAt: at(10),
    consumed: false,
    superseded: false,
    lateAcceptanceId: null,
  };
  const delivery: ConfirmationChallengeDelivery = {
    dispatch: {
      ...owner,
      id: id(8),
      messageId: id(9),
      sourceKind: 'AI_REPLY',
      body: challenge.presentedText!,
      dispatchStatus: 'ACCEPTED',
      deliveryContradiction: false,
      providerMessageId: 'provider-challenge',
      submittedAt: at(1),
    },
    message: {
      ...owner,
      id: id(9),
      direction: 'OUTBOUND',
      authorKind: 'AI',
      providerMessageId: 'provider-challenge',
    },
  };
  const reply: ConfirmationBatchMessage = {
    ...owner,
    id: id(10),
    batchId: id(5),
    direction: 'INBOUND',
    authorKind: 'CUSTOMER',
    contentKind: 'TEXT',
    body: 'sí',
    providerMessageId: 'provider-reply',
    quotedProviderMessageId: 'provider-challenge',
    receivedAt: at(3),
    timelinessInstant: at(2),
  };
  return {
    conversation: { ...owner, customerId: id(4) as string | null },
    batch: { ...owner, id: id(5), messageIds: [reply.id] },
    challenge: challenge as ConfirmationChallenge | null,
    delivery: delivery as ConfirmationChallengeDelivery | null,
    messages: [reply],
    intervening: false,
    now: at(4),
  };
}

type World = ReturnType<typeof world>;
const scope = {} as TransactionScope;

function service(state: World) {
  return new ConfirmationReplyService(
    {
      findConversationForUpdate: () =>
        Promise.resolve(state.conversation as never),
      findBatchById: () => Promise.resolve(state.batch as never),
    },
    {
      listBatchMessages: () => Promise.resolve(state.messages),
      findDelivery: () => Promise.resolve(state.delivery),
      hasInterveningMessage: () => Promise.resolve(state.intervening),
      listBatchReplyDispatches: () => Promise.resolve([]),
    },
    { findInScope: () => Promise.resolve(state.challenge) },
    () => state.now,
  );
}

const reply = (state: World, change: Partial<ConfirmationBatchMessage>) => {
  state.messages = [{ ...state.messages[0]!, ...change }];
};
const challenge = (state: World, change: Partial<ConfirmationChallenge>) => {
  state.challenge = { ...state.challenge!, ...change };
};
const dispatch = (
  state: World,
  change: Partial<ConfirmationChallengeDelivery['dispatch']>,
) => {
  state.delivery = {
    ...state.delivery!,
    dispatch: { ...state.delivery!.dispatch, ...change },
  };
};

describe('confirmation reply attribution', () => {
  it.each(['ACCEPTED', 'DELIVERED', 'READ'] as const)(
    'attributes a quoted reply to a %s challenge, with backend terms',
    async (dispatchStatus) => {
      const state = world();
      dispatch(state, { dispatchStatus });
      await expect(
        service(state).attributeInScope(scope, request),
      ).resolves.toEqual({
        kind: 'attributed',
        challengeId: id(6),
        replyMessageId: id(10),
        replyMessageIds: [id(10)],
        action: { command: 'cancelOwnBooking', bookingId: id(7) },
        termsFingerprint: 'terms-v1',
      });
    },
  );

  const second = (state: World, change: Partial<ConfirmationBatchMessage>) => {
    state.messages.push({
      ...state.messages[0]!,
      id: id(11),
      providerMessageId: 'provider-reply-2',
      receivedAt: at(3),
      ...change,
    });
    state.batch.messageIds.push(id(11));
  };

  it('attributes the complete ordered batch, whatever it says', async () => {
    const state = world();
    second(state, { body: 'No, esperá', quotedProviderMessageId: null });
    state.messages.reverse();
    await expect(
      service(state).attributeInScope(scope, request),
    ).resolves.toMatchObject({
      kind: 'attributed',
      replyMessageId: id(11),
      replyMessageIds: [id(10), id(11)],
    });
  });

  it('attributes two unquoted messages that follow the challenge', async () => {
    const state = world();
    reply(state, { quotedProviderMessageId: null });
    second(state, { quotedProviderMessageId: null });
    await expect(
      service(state).attributeInScope(scope, request),
    ).resolves.toMatchObject({ replyMessageIds: [id(10), id(11)] });
  });

  it.each([
    ['quotes something else', { quotedProviderMessageId: 'provider-other' }],
    ['is media', { contentKind: 'IMAGE' as const }],
    ['arrives after the deadline', { receivedAt: at(11) }],
    ['was sent before the challenge', { timelinessInstant: at(0) }],
  ])('refuses a batch whose second message %s', async (_name, change) => {
    const state = world();
    second(state, change);
    const result = await service(state).attributeInScope(scope, request);
    expect(result.kind).toBe('refused');
  });

  // As WAHA GOWS stores them: what we send is serialized, a quote is bare.
  const SENT = 'true_100000000000001@lid_3EB0A1B364805D14BC1CE3';
  const RECEIVED = 'false_100000000000001@lid_3A333F75A70D54000000';
  const waha = (quoted: string | null) => {
    const state = world();
    dispatch(state, { providerMessageId: SENT });
    state.delivery = {
      ...state.delivery!,
      message: { ...state.delivery!.message, providerMessageId: SENT },
    };
    reply(state, {
      providerMessageId: RECEIVED,
      quotedProviderMessageId: quoted,
    });
    // Only the quote can attribute it: something else was said since.
    state.intervening = true;
    return service(state).attributeInScope(scope, request);
  };

  it.each(['3EB0A1B364805D14BC1CE3', SENT])(
    'attributes a WAHA reply that quotes %s',
    async (quoted) => {
      await expect(waha(quoted)).resolves.toMatchObject({
        kind: 'attributed',
      });
    },
  );

  it.each(['3EB053B89BC02F19FF8D84', 'BC1CE3', null])(
    'does not attribute a WAHA reply that quotes %s',
    async (quoted) => {
      await expect(waha(quoted)).resolves.toMatchObject({
        kind: 'refused',
        reason: 'reply_not_quoted',
      });
    },
  );

  const refusals: [string, ConfirmationReplyRefusal, (state: World) => void][] =
    [
      [
        'foreign requester conversation',
        'requester_not_found',
        (s) => (s.conversation.customerId = id(99)),
      ],
      [
        'conversation on another connection',
        'requester_not_found',
        (s) => (s.conversation.connectionId = id(99)),
      ],
      [
        'batch of another conversation',
        'invalid_batch',
        (s) => (s.batch.conversationId = id(99)),
      ],
      [
        'partially loaded batch',
        'invalid_batch',
        (s) => s.batch.messageIds.push(id(11)),
      ],
      ['unknown challenge', 'challenge_not_found', (s) => (s.challenge = null)],
      [
        'challenge of another tenant',
        'challenge_not_found',
        (s) => challenge(s, { tenantId: id(99) }),
      ],
      [
        'challenge of another requester',
        'challenge_not_found',
        (s) => challenge(s, { requesterId: id(99) }),
      ],
      [
        'challenge for another action',
        'action_mismatch',
        (s) =>
          challenge(s, {
            action: {
              command: 'confirmHoldWithoutDeposit',
              bookingId: id(7),
            },
          }),
      ],
      [
        'consumed challenge',
        'challenge_consumed',
        (s) => challenge(s, { consumed: true }),
      ],
      [
        'superseded challenge',
        'challenge_superseded',
        (s) => challenge(s, { superseded: true }),
      ],
      [
        'challenge never dispatched',
        'challenge_not_shown',
        (s) => challenge(s, { dispatchId: null }),
      ],
      ['expired now', 'challenge_expired', (s) => (s.now = at(10))],
      [
        'reply sent at the deadline',
        'challenge_expired',
        (s) => reply(s, { timelinessInstant: at(10) }),
      ],
      [
        'reply arrived after the deadline',
        'challenge_expired',
        (s) => reply(s, { receivedAt: at(11) }),
      ],
      [
        'invalid deadline',
        'challenge_expired',
        (s) => challenge(s, { expiresAt: new Date(NaN) }),
      ],
      [
        'reply sent before the challenge',
        'reply_before_challenge',
        (s) => reply(s, { timelinessInstant: at(0) }),
      ],
      ['missing delivery', 'challenge_not_shown', (s) => (s.delivery = null)],
      ...(
        [
          'PENDING_SEND',
          'SUBMITTING',
          'SUPPRESSED',
          'UNKNOWN',
          'REJECTED',
          'FAILED_DEFINITIVE',
          'FAILED_UNCERTAIN',
        ] as const
      ).map((dispatchStatus): (typeof refusals)[number] => [
        `${dispatchStatus} dispatch`,
        'challenge_not_shown',
        (s) => dispatch(s, { dispatchStatus }),
      ]),
      [
        'contradicted delivery',
        'challenge_not_shown',
        (s) => dispatch(s, { deliveryContradiction: true }),
      ],
      [
        'dispatched text differing from the challenge',
        'challenge_not_shown',
        (s) => dispatch(s, { body: 'otro texto' }),
      ],
      [
        'manual CRM dispatch',
        'challenge_not_shown',
        (s) => dispatch(s, { sourceKind: 'CRM_MANUAL' }),
      ],
      [
        'dispatch of another conversation',
        'challenge_not_shown',
        (s) => dispatch(s, { conversationId: id(99) }),
      ],
      [
        'provider identity mismatch',
        'challenge_not_shown',
        (s) => dispatch(s, { providerMessageId: 'other' }),
      ],
      [
        'no quote after something else was said',
        'reply_not_quoted',
        (s) => {
          reply(s, { quotedProviderMessageId: null });
          s.intervening = true;
        },
      ],
      [
        'no quote and media instead of text',
        'reply_not_attributable',
        (s) =>
          reply(s, { quotedProviderMessageId: null, contentKind: 'IMAGE' }),
      ],
      [
        'no quote, sent before the challenge',
        'reply_before_challenge',
        (s) =>
          reply(s, {
            quotedProviderMessageId: null,
            timelinessInstant: at(0),
          }),
      ],
      [
        'wrong quote',
        'reply_not_quoted',
        (s) => reply(s, { quotedProviderMessageId: 'provider-other' }),
      ],
      ['empty batch', 'invalid_batch', (s) => (s.batch.messageIds = [])],
      ...(
        [
          ['another tenant', { tenantId: id(99) }],
          ['another connection', { connectionId: id(99) }],
          ['another conversation', { conversationId: id(99) }],
          ['another batch', { batchId: id(99) }],
          ['outbound direction', { direction: 'OUTBOUND' }],
          ['staff author', { authorKind: 'HUMAN' }],
          ['ambiguous author', { authorKind: 'AMBIGUOUS' }],
          ['no provider identity', { providerMessageId: null }],
          ['media', { contentKind: 'IMAGE' }],
          ['blank text', { body: '  ' }],
        ] as const
      ).map(([name, change]): (typeof refusals)[number] => [
        `reply with ${name}`,
        'reply_not_attributable',
        (s) => reply(s, change),
      ]),
    ];

  it.each(refusals)('refuses %s', async (_name, reason, arrange) => {
    const state = world();
    arrange(state);
    await expect(
      service(state).attributeInScope(scope, request),
    ).resolves.toEqual({ kind: 'refused', reason });
  });

  it('attributes an unquoted reply that immediately follows the challenge', async () => {
    const state = world();
    reply(state, { quotedProviderMessageId: null });
    await expect(
      service(state).attributeInScope(scope, request),
    ).resolves.toMatchObject({ kind: 'attributed', replyMessageId: id(10) });
  });

  it('keeps a quoted reply attributable after other messages', async () => {
    const state = world();
    state.intervening = true;
    await expect(
      service(state).attributeInScope(scope, request),
    ).resolves.toMatchObject({ kind: 'attributed' });
  });

  it('compares current terms only when the caller supplies them', async () => {
    const facade = service(world());
    await expect(
      facade.attributeInScope(scope, {
        ...request,
        currentTermsFingerprint: 'terms-v1',
      }),
    ).resolves.toMatchObject({ kind: 'attributed' });
    await expect(
      facade.attributeInScope(scope, {
        ...request,
        currentTermsFingerprint: 'terms-v2',
      }),
    ).resolves.toEqual({ kind: 'refused', reason: 'challenge_changed' });
  });

  it('refuses identifiers that are not backend UUIDs', async () => {
    await expect(
      service(world()).attributeInScope(scope, {
        ...request,
        challengeId: 'sí, confirmo',
      }),
    ).resolves.toEqual({ kind: 'refused', reason: 'invalid_request' });
  });

  it('repeats the answer on retry until the challenge is consumed or expires', async () => {
    const state = world();
    const facade = service(state);
    const first = await facade.attributeInScope(scope, request);
    expect(first.kind).toBe('attributed');
    await expect(facade.attributeInScope(scope, request)).resolves.toEqual(
      first,
    );

    state.now = at(10);
    await expect(facade.attributeInScope(scope, request)).resolves.toEqual({
      kind: 'refused',
      reason: 'challenge_expired',
    });

    // Recovering an admitted command goes by its identity, not through here.
    challenge(state, { consumed: true });
    await expect(facade.attributeInScope(scope, request)).resolves.toEqual({
      kind: 'refused',
      reason: 'challenge_consumed',
    });
  });
});
