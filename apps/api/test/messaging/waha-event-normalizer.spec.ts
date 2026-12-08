import { describe, expect, it } from 'vitest';
import { createAuthenticatedWebhookIngress } from '../../src/modules/messaging/adapters/in/webhook/authenticated-webhook-ingress.factory.js';
import {
  extractSafeWahaMediaRef,
  normalizeWahaEvent,
  parseWahaProviderTimestamp,
} from '../../src/modules/messaging/adapters/in/webhook/waha-event-normalizer.js';
import { WAHA_PROVIDER_ID } from '../../src/modules/messaging/adapters/out/waha/waha-pinning.js';
import type { TrustedConnectionAssignment } from '../../src/modules/messaging/application/ports/index.js';
import {
  FIXTURE_TIMESTAMPS,
  identityAndAttributionFixtures,
} from '../conformance/messaging-transport.fixtures.js';

function buildIngress(
  parsedPayload: unknown,
  assignment: TrustedConnectionAssignment = identityAndAttributionFixtures.activePrimary,
) {
  return createAuthenticatedWebhookIngress({
    provider: WAHA_PROVIDER_ID,
    assignment,
    receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
    parsedPayload,
    authenticationKind: 'cryptographic_signature',
  });
}

describe('normalizeWahaEvent (MSG-03 I2)', () => {
  it('normalizes inbound customer messages with verified E.164 phone vs @lid without fabricating phone from pushName', () => {
    const withPhone = normalizeWahaEvent(
      buildIngress({
        event: 'message.any',
        session: 'inst-alpha-main',
        payload: {
          id: 'false_5491112345678@s.whatsapp.net_MSG1',
          timestamp: Date.parse(FIXTURE_TIMESTAMPS.providerSentAt) / 1000,
          from: '5491112345678@s.whatsapp.net',
          to: '5491100000000@c.us',
          fromMe: false,
          body: 'Hola, quiero reservar.',
          hasMedia: false,
          _data: { notifyName: '+5491199999999' },
        },
      }),
    );

    expect(withPhone).toEqual({
      kind: 'normalized',
      event: {
        kind: 'message',
        message: {
          version: 'v1',
          tenantId: 'tenant-alpha',
          connectionId: 'conn-alpha-main',
          provider: WAHA_PROVIDER_ID,
          providerInstanceKey: 'inst-alpha-main',
          providerMessageId: 'false_5491112345678@s.whatsapp.net_MSG1',
          sender: {
            provider: WAHA_PROVIDER_ID,
            providerInstanceKey: 'inst-alpha-main',
            connectionId: 'conn-alpha-main',
            externalSenderId: '5491112345678@s.whatsapp.net',
            verifiedPhoneE164: '+5491112345678',
          },
          direction: 'INBOUND',
          author: 'CUSTOMER',
          technicalOrigin: 'customer_inbound',
          authorshipEvidence: 'customer_inbound_signal',
          providerSentAt: FIXTURE_TIMESTAMPS.providerSentAt,
          receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
          content: { kind: 'text', text: 'Hola, quiero reservar.' },
        },
      },
    });

    const lidMessage = normalizeWahaEvent(
      buildIngress({
        event: 'message.any',
        session: 'inst-alpha-main',
        payload: {
          id: 'false_184729104829104@lid_MSG2',
          timestamp: Date.parse(FIXTURE_TIMESTAMPS.providerSentAt) / 1000,
          from: '184729104829104@lid',
          to: '5491100000000@c.us',
          fromMe: false,
          body: 'Consulta desde LID',
          hasMedia: false,
          pushName: '+5491199999999',
        },
      }),
    );

    expect(lidMessage.kind).toBe('normalized');
    if (
      lidMessage.kind === 'normalized' &&
      lidMessage.event.kind === 'message'
    ) {
      expect(lidMessage.event.message.sender.externalSenderId).toBe(
        '184729104829104@lid',
      );
      expect(lidMessage.event.message.sender.verifiedPhoneE164).toBeUndefined();
    }
  });

  it('inverts from/to for fromMe: true and distinguishes api_echo, native HUMAN, AMBIGUOUS, UNRESOLVED and contradictory signals', () => {
    const apiEcho = normalizeWahaEvent(
      buildIngress({
        event: 'message.any',
        session: 'inst-alpha-main',
        payload: {
          id: 'true_184729104829104@lid_ECHO1',
          from: '5491100000000@c.us',
          to: '184729104829104@lid',
          fromMe: true,
          source: 'api',
          body: 'Respuesta por API',
        },
      }),
    );
    expect(apiEcho.kind).toBe('normalized');
    if (apiEcho.kind === 'normalized' && apiEcho.event.kind === 'message') {
      expect(apiEcho.event.message.sender.externalSenderId).toBe(
        '184729104829104@lid',
      );
      expect(apiEcho.event.message).toMatchObject({
        direction: 'OUTBOUND',
        author: 'UNRESOLVED',
        technicalOrigin: 'api_echo',
        authorshipEvidence: 'provider_confirmed_self_echo',
      });
    }

    const nativeHuman = normalizeWahaEvent(
      buildIngress({
        event: 'message.any',
        session: 'inst-alpha-main',
        payload: {
          id: 'true_184729104829104@lid_APP1',
          from: '5491100000000@c.us',
          to: '184729104829104@lid',
          fromMe: true,
          source: 'app',
          body: 'Te atiendo personalmente.',
        },
      }),
    );
    expect(nativeHuman.kind).toBe('normalized');
    if (
      nativeHuman.kind === 'normalized' &&
      nativeHuman.event.kind === 'message'
    ) {
      expect(nativeHuman.event.message).toMatchObject({
        direction: 'OUTBOUND',
        author: 'HUMAN',
        technicalOrigin: 'native_client',
        authorshipEvidence: 'provider_confirmed_native_human',
      });
    }

    const ambiguous = normalizeWahaEvent(
      buildIngress({
        event: 'message.any',
        session: 'inst-alpha-main',
        payload: {
          id: 'true_184729104829104@lid_AMB1',
          from: '5491100000000@c.us',
          to: '184729104829104@lid',
          fromMe: true,
          source: 'unknown_bridge',
          body: 'Origen ambiguo',
        },
      }),
    );
    expect(ambiguous.kind).toBe('normalized');
    if (ambiguous.kind === 'normalized' && ambiguous.event.kind === 'message') {
      expect(ambiguous.event.message).toMatchObject({
        direction: 'OUTBOUND',
        author: 'AMBIGUOUS',
        technicalOrigin: 'unknown',
        authorshipEvidence: 'provider_ambiguous_outbound',
      });
    }

    const unresolved = normalizeWahaEvent(
      buildIngress({
        event: 'message.any',
        session: 'inst-alpha-main',
        payload: {
          id: 'true_184729104829104@lid_UNR1',
          from: '5491100000000@c.us',
          to: '184729104829104@lid',
          fromMe: true,
          body: 'Sin source',
        },
      }),
    );
    expect(unresolved.kind).toBe('normalized');
    if (
      unresolved.kind === 'normalized' &&
      unresolved.event.kind === 'message'
    ) {
      expect(unresolved.event.message).toMatchObject({
        direction: 'OUTBOUND',
        author: 'UNRESOLVED',
        technicalOrigin: 'unknown',
        authorshipEvidence: 'insufficient_provider_signal',
      });
    }

    // MSG-02 PR #147 correction #1: contradictory inbound + api_echo stays indeterminate.
    const contradictory = normalizeWahaEvent(
      buildIngress({
        event: 'message.any',
        session: 'inst-alpha-main',
        payload: {
          id: 'false_184729104829104@lid_CONTRA1',
          from: '184729104829104@lid',
          to: '5491100000000@c.us',
          fromMe: false,
          source: 'api',
          body: 'Contradictorio',
        },
      }),
    );
    expect(contradictory.kind).toBe('normalized');
    if (
      contradictory.kind === 'normalized' &&
      contradictory.event.kind === 'message'
    ) {
      expect(contradictory.event.message).toMatchObject({
        direction: 'OUTBOUND',
        author: 'UNRESOLVED',
        technicalOrigin: 'unknown',
        authorshipEvidence: 'insufficient_provider_signal',
      });
    }
  });

  it('strictly validates providerSentAt calendar dates and omits impossible or invalid timestamps', () => {
    expect(
      parseWahaProviderTimestamp('2026-02-30T14:00:00.000Z'),
    ).toBeUndefined();
    expect(
      parseWahaProviderTimestamp('2026-12-07T24:00:00.000Z'),
    ).toBeUndefined();
    expect(parseWahaProviderTimestamp('not-a-timestamp')).toBeUndefined();
    expect(parseWahaProviderTimestamp(-10)).toBeUndefined();
    expect(parseWahaProviderTimestamp(Number.NaN)).toBeUndefined();
    expect(
      parseWahaProviderTimestamp(
        Date.parse(FIXTURE_TIMESTAMPS.providerSentAt) / 1000,
      ),
    ).toBe(FIXTURE_TIMESTAMPS.providerSentAt);
  });

  it('ignores non-individual chats (groups, status, newsletter) and mismatched sessions', () => {
    for (const from of [
      '120363012345678901@g.us',
      'status@broadcast',
      '120363000000000000@newsletter',
    ]) {
      expect(
        normalizeWahaEvent(
          buildIngress({
            event: 'message.any',
            session: 'inst-alpha-main',
            payload: {
              id: 'false_group_1',
              from,
              to: '5491100000000@c.us',
              fromMe: false,
              body: 'Ignorar',
            },
          }),
        ),
      ).toEqual({
        kind: 'ignored',
        reason: 'unsupported_event',
        providerEventName: 'message.any',
      });
    }

    expect(
      normalizeWahaEvent(
        buildIngress({
          event: 'message.any',
          session: 'inst-other-session',
          payload: {
            id: 'false_184729104829104@lid_X',
            from: '184729104829104@lid',
            fromMe: false,
            body: 'Sesión cruzada',
          },
        }),
      ),
    ).toEqual({
      kind: 'ignored',
      reason: 'stale_binding',
      providerEventName: 'message.any',
    });
  });

  it('normalizes session-bound image/pdf media references and rejects cross-session or traversal URLs', () => {
    expect(
      extractSafeWahaMediaRef(
        'http://waha:3000/api/files/inst-alpha-main/media-receipt-jpg-1.jpg',
        'inst-alpha-main',
      ),
    ).toBe('media-receipt-jpg-1.jpg');

    // Cross-session and path traversal must be rejected.
    expect(
      extractSafeWahaMediaRef(
        'http://waha:3000/api/files/inst-beta-main/media-receipt-jpg-1.jpg',
        'inst-alpha-main',
      ),
    ).toBeUndefined();
    expect(
      extractSafeWahaMediaRef(
        'http://waha:3000/api/files/inst-alpha-main/..%2Fsecret.env',
        'inst-alpha-main',
      ),
    ).toBeUndefined();

    const imageResult = normalizeWahaEvent(
      buildIngress({
        event: 'message.any',
        session: 'inst-alpha-main',
        payload: {
          id: 'false_184729104829104@lid_IMG1',
          from: '184729104829104@lid',
          fromMe: false,
          hasMedia: true,
          body: 'Comprobante',
          media: {
            url: 'http://waha:3000/api/files/inst-alpha-main/media-receipt-jpg-1',
            mimetype: 'image/jpeg',
            error: null,
          },
          replyTo: { id: 'wamid-original-quote' },
        },
      }),
    );

    expect(imageResult.kind).toBe('normalized');
    if (
      imageResult.kind === 'normalized' &&
      imageResult.event.kind === 'message'
    ) {
      expect(imageResult.event.message.quotedProviderMessageId).toBe(
        'wamid-original-quote',
      );
      expect(imageResult.event.message.content).toEqual({
        kind: 'image',
        mediaRef: 'media-receipt-jpg-1',
        declaredMimeType: 'image/jpeg',
        caption: 'Comprobante',
      });
    }

    const crossSessionMedia = normalizeWahaEvent(
      buildIngress({
        event: 'message.any',
        session: 'inst-alpha-main',
        payload: {
          id: 'false_184729104829104@lid_IMG2',
          from: '184729104829104@lid',
          fromMe: false,
          hasMedia: true,
          media: {
            url: 'http://waha:3000/api/files/inst-other/stolen.jpg',
            mimetype: 'image/jpeg',
          },
        },
      }),
    );
    expect(crossSessionMedia.kind).toBe('normalized');
    if (
      crossSessionMedia.kind === 'normalized' &&
      crossSessionMedia.event.kind === 'message'
    ) {
      expect(crossSessionMedia.event.message.content.kind).toBe('unsupported');
    }
  });

  it('normalizes message.ack conservatively (ack -1 -> FAILED/uncertain) and session.status without fabricating QR webhooks', () => {
    const failedAck = normalizeWahaEvent(
      buildIngress({
        event: 'message.ack',
        session: 'inst-alpha-main',
        payload: {
          id: 'true_184729104829104@lid_OUT1',
          ack: -1,
          ackName: 'ERROR',
        },
      }),
    );
    expect(failedAck).toEqual({
      kind: 'normalized',
      event: {
        kind: 'delivery',
        update: {
          tenantId: 'tenant-alpha',
          connectionId: 'conn-alpha-main',
          providerInstanceKey: 'inst-alpha-main',
          providerMessageId: 'true_184729104829104@lid_OUT1',
          occurredAt: FIXTURE_TIMESTAMPS.receivedAt,
          receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
          state: 'FAILED',
          failureEvidence: 'uncertain',
        },
      },
    });

    const qrStatus = normalizeWahaEvent(
      buildIngress({
        event: 'session.status',
        session: 'inst-alpha-main',
        payload: { status: 'SCAN_QR_CODE' },
      }),
    );
    // WAHA does not push QR data in webhooks; SCAN_QR_CODE stays a DISCONNECTED observation.
    expect(qrStatus).toEqual({
      kind: 'normalized',
      event: {
        kind: 'connection',
        observation: {
          tenantId: 'tenant-alpha',
          connectionId: 'conn-alpha-main',
          providerInstanceKey: 'inst-alpha-main',
          state: 'DISCONNECTED',
          observedAt: FIXTURE_TIMESTAMPS.receivedAt,
        },
      },
    });

    const workingStatus = normalizeWahaEvent(
      buildIngress({
        event: 'session.status',
        session: 'inst-alpha-main',
        payload: { status: 'WORKING' },
      }),
    );
    expect(workingStatus).toEqual({
      kind: 'normalized',
      event: {
        kind: 'connection',
        observation: {
          tenantId: 'tenant-alpha',
          connectionId: 'conn-alpha-main',
          providerInstanceKey: 'inst-alpha-main',
          state: 'CONNECTED',
          observedAt: FIXTURE_TIMESTAMPS.receivedAt,
        },
      },
    });
  });
});
