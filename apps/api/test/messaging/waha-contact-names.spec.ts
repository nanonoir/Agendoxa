// WhatsApp contact names (BR-CLI-01, ND-5A): sanitizer, push-name extraction,
// saved-name lookup adapter, contacts-storage drift sync and the lookup job.
// Plain unit tests: no WAHA, PostgreSQL or pg-boss.

import { describe, expect, it, vi } from 'vitest';
import { createAuthenticatedWebhookIngress } from '../../src/modules/messaging/adapters/in/webhook/authenticated-webhook-ingress.factory.js';
import { normalizeWahaEvent } from '../../src/modules/messaging/adapters/in/webhook/waha-event-normalizer.js';
import {
  InMemoryWebhookSecretResolver,
  validateWahaAdapterConfig,
} from '../../src/modules/messaging/adapters/out/waha/waha-config.js';
import { WahaContactDirectoryAdapter } from '../../src/modules/messaging/adapters/out/waha/waha-contact-directory.adapter.js';
import { WahaHttpClient } from '../../src/modules/messaging/adapters/out/waha/waha-http.client.js';
import { WAHA_PROVIDER_ID } from '../../src/modules/messaging/adapters/out/waha/waha-pinning.js';
import { WahaSessionLifecycleAdapter } from '../../src/modules/messaging/adapters/out/waha/waha-session-lifecycle.adapter.js';
import type {
  ChannelConnectionRepository,
  ExternalIdentityNameLookupTarget,
} from '../../src/modules/messaging/application/ports/channel-connection.repository.js';
import type {
  MessagingContactDirectoryPort,
  SavedContactNameResult,
  TrustedConnectionAssignment,
} from '../../src/modules/messaging/application/ports/index.js';
import {
  ContactNameService,
  CONTACT_NAME_REFRESH_BATCH,
} from '../../src/modules/messaging/application/use-cases/contact-name.service.js';
import { sanitizeContactDisplayName } from '../../src/modules/messaging/domain/contact-display-name.js';
import type { ScheduledAction } from '../../src/platform/jobs/index.js';
import type { TransactionRunner } from '../../src/platform/transactions/transaction-runner.js';
import {
  FIXTURE_TIMESTAMPS,
  identityAndAttributionFixtures,
  webhookAuthenticationFixtures,
} from '../conformance/messaging-transport.fixtures.js';

describe('sanitizeContactDisplayName', () => {
  it('collapses whitespace, strips control, format and bidi characters and trims', () => {
    expect(sanitizeContactDisplayName('  Ana \t\n  María  ')).toBe('Ana María');
    expect(sanitizeContactDisplayName('\u202EAna\u200B\u0007')).toBe('Ana');
    expect(sanitizeContactDisplayName('\u2066Nahuel\u2069')).toBe('Nahuel');
  });

  it('turns empty or non-text input into an absent name', () => {
    expect(sanitizeContactDisplayName('   \u200B\u202E ')).toBeUndefined();
    expect(sanitizeContactDisplayName('')).toBeUndefined();
    expect(sanitizeContactDisplayName(undefined)).toBeUndefined();
    expect(sanitizeContactDisplayName(42)).toBeUndefined();
  });

  it('caps the length at 80 characters without splitting a character', () => {
    const capped = sanitizeContactDisplayName('a'.repeat(200));
    expect(capped).toHaveLength(80);
    const emoji = sanitizeContactDisplayName('🙂'.repeat(200));
    expect(Array.from(emoji ?? '')).toHaveLength(80);
  });
});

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

function messageEvent(payload: Record<string, unknown>) {
  const result = normalizeWahaEvent(
    buildIngress({
      event: 'message.any',
      engine: 'GOWS',
      session: 'inst-alpha-main',
      me: { id: '5491100000000@c.us', lid: '998877665544332@lid' },
      payload: {
        id: 'false_184729104829104@lid_NAME1',
        timestamp: Date.parse(FIXTURE_TIMESTAMPS.providerSentAt) / 1000,
        hasMedia: false,
        body: 'Hola',
        ...payload,
      },
    }),
  );
  if (result.kind !== 'normalized' || result.event.kind !== 'message') {
    throw new Error('expected a normalized message');
  }
  return result.event.message;
}

describe('push name extraction (normalizer)', () => {
  const inbound = {
    from: '184729104829104@lid',
    to: null,
    fromMe: false,
    source: 'app',
  };

  it('carries the sanitized push name of a customer inbound message only as display text', () => {
    const message = messageEvent({
      ...inbound,
      _data: {
        Info: {
          IsFromMe: false,
          Chat: '184729104829104@lid',
          PushName: '  \u202ENahuel\u200B  Noir ',
        },
      },
    });
    expect(message.sender.displayName).toBe('Nahuel Noir');
    expect(message.sender.externalSenderId).toBe('184729104829104@lid');
    expect(message.sender.verifiedPhoneE164).toBeUndefined();
  });

  it('omits a blank or non-text push name', () => {
    for (const PushName of ['   ', '\u200B', 7, null]) {
      const message = messageEvent({
        ...inbound,
        _data: { Info: { IsFromMe: false, PushName } },
      });
      expect(message.sender).not.toHaveProperty('displayName');
    }
  });

  it('never reads the name from outbound, echo or contradictory events', () => {
    const outbound = messageEvent({
      from: null,
      to: '184729104829104@lid',
      fromMe: true,
      source: 'app',
      _data: { Info: { IsFromMe: true, PushName: 'Dueño del negocio' } },
    });
    expect(outbound.author).not.toBe('CUSTOMER');
    expect(outbound.sender).not.toHaveProperty('displayName');

    const contradictory = messageEvent({
      ...inbound,
      source: 'api',
      _data: { Info: { IsFromMe: false, PushName: 'Intruso' } },
    });
    expect(contradictory.author).toBe('UNRESOLVED');
    expect(contradictory.sender).not.toHaveProperty('displayName');
  });
});

type Fetch = typeof fetch;

function harness(fetchImpl: Fetch) {
  const config = validateWahaAdapterConfig({
    baseUrl: 'http://127.0.0.1:3999',
    apiKey: 'waha-key',
    timeoutMs: 1_000,
    webhookCallbackUrl: 'http://host.docker.internal:3199/webhooks/waha',
    enableMessageStorage: true,
  });
  const httpClient = new WahaHttpClient({ config, fetchImpl });
  const secretResolver = new InMemoryWebhookSecretResolver([
    {
      credentialRef:
        webhookAuthenticationFixtures.primaryCredential.credentialRef,
      providerInstanceKey:
        identityAndAttributionFixtures.activePrimary.providerInstanceKey,
      connectionId: identityAndAttributionFixtures.activePrimary.connectionId,
      secret: { activeKey: 'hmac-secret' },
    },
  ]);
  return {
    config,
    contacts: new WahaContactDirectoryAdapter({ config, httpClient }),
    lifecycle: new WahaSessionLifecycleAdapter({
      config,
      httpClient,
      secretResolver,
    }),
  };
}

const urlOf = (input: string | URL | Request) =>
  typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('WahaContactDirectoryAdapter', () => {
  const query = {
    tenantId: 'tenant-alpha',
    connectionId: 'conn-alpha-main',
    providerInstanceKey: 'inst-alpha-main',
  };

  it('reads the saved name of a phone sender with the contact and session query', async () => {
    const calls: string[] = [];
    const { contacts } = harness(((url: string | URL | Request) => {
      calls.push(urlOf(url));
      return Promise.resolve(
        json(200, {
          id: '5491112345678@c.us',
          name: ' Nahuel\u200B  Agendado ',
        }),
      );
    }) as Fetch);
    await expect(
      contacts.readSavedContactName({
        ...query,
        externalSenderId: '5491112345678@s.whatsapp.net',
      }),
    ).resolves.toEqual({ kind: 'found', name: 'Nahuel Agendado' });
    expect(calls).toEqual([
      'http://127.0.0.1:3999/api/contacts?contactId=5491112345678%40s.whatsapp.net&session=inst-alpha-main',
    ]);
  });

  it('resolves an @lid sender to its phone JID before reading the contact', async () => {
    const calls: string[] = [];
    const { contacts } = harness(((url: string | URL | Request) => {
      const target = urlOf(url);
      calls.push(target);
      return Promise.resolve(
        target.includes('/lids/')
          ? json(200, { lid: '184729104829104@lid', pn: '5491112345678@c.us' })
          : json(200, { name: 'Ana' }),
      );
    }) as Fetch);
    await expect(
      contacts.readSavedContactName({
        ...query,
        externalSenderId: '184729104829104@lid',
      }),
    ).resolves.toEqual({ kind: 'found', name: 'Ana' });
    expect(calls).toEqual([
      'http://127.0.0.1:3999/api/inst-alpha-main/lids/184729104829104%40lid',
      'http://127.0.0.1:3999/api/contacts?contactId=5491112345678%40c.us&session=inst-alpha-main',
    ]);
  });

  it('reports no saved name when the LID has no phone or the contact has no name', async () => {
    const noPhone = harness((() =>
      Promise.resolve(json(200, { lid: 'x@lid', pn: null }))) as Fetch);
    await expect(
      noPhone.contacts.readSavedContactName({
        ...query,
        externalSenderId: '184729104829104@lid',
      }),
    ).resolves.toEqual({ kind: 'not_saved' });

    const noName = harness((() =>
      Promise.resolve(json(200, { id: '1@c.us', name: '  ' }))) as Fetch);
    await expect(
      noName.contacts.readSavedContactName({
        ...query,
        externalSenderId: '5491112345678@c.us',
      }),
    ).resolves.toEqual({ kind: 'not_saved' });
  });

  it('degrades to unavailable when contacts storage is disabled or WAHA fails', async () => {
    const disabled = harness((() =>
      Promise.resolve(
        json(500, { message: 'storage disabled: contacts' }),
      )) as Fetch);
    await expect(
      disabled.contacts.readSavedContactName({
        ...query,
        externalSenderId: '5491112345678@c.us',
      }),
    ).resolves.toEqual({ kind: 'unavailable', reason: 'storage_disabled' });

    const down = harness((() =>
      Promise.reject(new TypeError('connect ECONNREFUSED'))) as Fetch);
    await expect(
      down.contacts.readSavedContactName({
        ...query,
        externalSenderId: '5491112345678@c.us',
      }),
    ).resolves.toMatchObject({ kind: 'unavailable', reason: 'failed' });
  });
});

describe('WahaSessionLifecycleAdapter contacts storage drift (ND-5A)', () => {
  const primary = identityAndAttributionFixtures.activePrimary;
  const command = {
    tenantId: primary.tenantId,
    connectionId: primary.connectionId,
    providerInstanceKey: primary.providerInstanceKey,
    webhookCredentialRef: webhookAuthenticationFixtures.primaryCredential,
  };

  function session(contacts: boolean | undefined, status = 'WORKING') {
    const webhook = {
      url: `http://host.docker.internal:3199/webhooks/waha/${primary.connectionId}`,
      events: ['message.any', 'message.ack', 'session.status'],
      hmac: { key: 'hmac-secret' },
    };
    return {
      name: primary.providerInstanceKey,
      status,
      config: {
        webhooks: [webhook],
        ...(contacts === undefined
          ? {}
          : { gows: { storage: { messages: true, contacts } } }),
      },
    };
  }

  function run(existing: ReturnType<typeof session>) {
    const calls: { method: string; url: string; body: unknown }[] = [];
    const { lifecycle } = harness(((
      url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const method = init?.method ?? 'GET';
      calls.push({
        method,
        url: urlOf(url).replace('http://127.0.0.1:3999', ''),
        body:
          typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(json(200, existing));
    }) as Fetch);
    return { lifecycle, calls };
  }

  it('syncs a session whose stored config has contacts storage disabled with one PUT and no logout or QR', async () => {
    const { lifecycle, calls } = run(session(false));
    await expect(lifecycle.ensureInstance(command)).resolves.toEqual({
      kind: 'ready',
      providerInstanceKey: primary.providerInstanceKey,
      alreadyExisted: true,
    });
    const puts = calls.filter(({ method }) => method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0]?.body).toMatchObject({
      config: { gows: { storage: { contacts: true } } },
    });
    expect(calls.some(({ url }) => /logout|auth\/qr|\/start/.test(url))).toBe(
      false,
    );
  });

  it('leaves a session alone once contacts storage is enabled or not reported', async () => {
    for (const contacts of [true, undefined]) {
      const { lifecycle, calls } = run(session(contacts));
      await lifecycle.ensureInstance(command);
      expect(calls.filter(({ method }) => method === 'PUT')).toHaveLength(0);
    }
  });
});

describe('ContactNameService', () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const identityId = '22222222-2222-4222-8222-222222222222';
  const now = new Date('2026-12-18T12:00:00.000Z');
  const action = (generation: string): ScheduledAction => ({
    version: 1,
    tenantId,
    kind: 'contact.name-lookup.v1',
    targetId: identityId,
    generation,
    dueAt: now.toISOString(),
    dedupeKey: `${tenantId}:contact.name-lookup.v1:${identityId}:${generation}`,
  });
  const target = (
    overrides: Partial<ExternalIdentityNameLookupTarget> = {},
  ): ExternalIdentityNameLookupTarget => ({
    identityId,
    tenantId,
    connectionId: 'conn-1',
    providerInstanceKey: 'inst-1',
    externalSenderId: '184729104829104@lid',
    eligible: true,
    ...overrides,
  });

  function build(
    result: SavedContactNameResult,
    found: ExternalIdentityNameLookupTarget | null = target(),
  ) {
    const scope = {} as never;
    const transactions: TransactionRunner = {
      runInTenant: (_tenant, work) => work(scope),
    };
    const repository = {
      findExternalIdentityForNameLookup: vi.fn(() => Promise.resolve(found)),
      recordSavedNameLookup: vi.fn(() => Promise.resolve(true)),
      listIdentitiesDueForNameRefresh: vi.fn(() =>
        Promise.resolve([{ identityId, tenantId }]),
      ),
    };
    const directory = {
      readSavedContactName: vi.fn(() => Promise.resolve(result)),
    } satisfies MessagingContactDirectoryPort;
    const scheduler = {
      enqueue: vi.fn(() =>
        Promise.resolve({ kind: 'scheduled' as const, jobId: 'job' }),
      ),
      cancel: vi.fn(() => Promise.resolve()),
    };
    const service = new ContactNameService(
      null,
      transactions,
      repository as unknown as ChannelConnectionRepository,
      scheduler,
      directory,
      () => now,
    );
    return { service, repository, directory, scheduler };
  }

  it('stores the saved name for the identity connection', async () => {
    const { service, repository, directory } = build({
      kind: 'found',
      name: 'Nahuel',
    });
    await service.handleLookup(action('initial'));
    expect(directory.readSavedContactName).toHaveBeenCalledWith({
      tenantId,
      connectionId: 'conn-1',
      providerInstanceKey: 'inst-1',
      externalSenderId: '184729104829104@lid',
    });
    expect(repository.recordSavedNameLookup).toHaveBeenCalledWith(
      expect.anything(),
      { tenantId, identityId, name: 'Nahuel', now },
    );
  });

  it('keeps the push name when there is no saved name or storage is disabled, recording only the lookup', async () => {
    for (const result of [
      { kind: 'not_saved' },
      { kind: 'unavailable', reason: 'storage_disabled' },
    ] as const) {
      const { service, repository } = build(result);
      await service.handleLookup(action('initial'));
      expect(repository.recordSavedNameLookup).toHaveBeenCalledWith(
        expect.anything(),
        { tenantId, identityId, now },
      );
    }
  });

  it('lets the queue retry a provider failure and records the lookup on the last attempt', async () => {
    const failure = { kind: 'unavailable', reason: 'failed' } as const;
    const first = build(failure);
    await expect(
      first.service.handleLookup(action('initial'), {
        attempt: 1,
        maxAttempts: 3,
      }),
    ).rejects.toThrow('contact_name_provider_unavailable');
    expect(first.repository.recordSavedNameLookup).not.toHaveBeenCalled();

    const last = build(failure);
    await last.service.handleLookup(action('initial'), {
      attempt: 3,
      maxAttempts: 3,
    });
    expect(last.repository.recordSavedNameLookup).toHaveBeenCalledOnce();
  });

  it('does nothing for an ineligible or missing identity', async () => {
    for (const found of [target({ eligible: false }), null]) {
      const { service, repository, directory } = build(
        { kind: 'found', name: 'X' },
        found,
      );
      await service.handleLookup(action('initial'));
      expect(directory.readSavedContactName).not.toHaveBeenCalled();
      expect(repository.recordSavedNameLookup).not.toHaveBeenCalled();
    }
  });

  it('enqueues a bounded refresh batch and scans at most once per gap', async () => {
    const { service, repository, scheduler } = build({ kind: 'not_saved' });
    await service.reconcileDue();
    await service.reconcileDue();
    expect(repository.listIdentitiesDueForNameRefresh).toHaveBeenCalledTimes(1);
    expect(repository.listIdentitiesDueForNameRefresh).toHaveBeenCalledWith(
      new Date(now.getTime() - 12 * 60 * 60 * 1000),
      CONTACT_NAME_REFRESH_BATCH,
    );
    expect(scheduler.enqueue).toHaveBeenCalledOnce();
    expect(scheduler.enqueue).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: 'contact.name-lookup.v1',
        tenantId,
        targetId: identityId,
        generation: expect.stringMatching(/^refresh-\d+$/),
      }),
    );
  });

  it('does not run without the provider directory', async () => {
    const service = new ContactNameService(
      null,
      { runInTenant: (_t, work) => work({} as never) },
      {} as ChannelConnectionRepository,
      { enqueue: vi.fn(), cancel: vi.fn() },
      null,
    );
    await expect(service.reconcileDue()).resolves.toBeUndefined();
    await expect(
      service.handleLookup(action('initial')),
    ).resolves.toBeUndefined();
  });
});
