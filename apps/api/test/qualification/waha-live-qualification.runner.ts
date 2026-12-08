// Controlled CLI runner for live WAHA/GOWS technical qualification (INT-Q-05,
// MSG-03 #112, Phase I6). Excluded from `apps/api/dist/` (`tsconfig.build.json`).
//
// Safety gates:
// - `--mode=preflight` ONLY queries `GET /api/version` to confirm pinned
//   version (`2026.11.1`) and engine (`GOWS`); it never creates sessions,
//   links WhatsApp, or sends messages.
// - `--mode=session-setup` and `--mode=probe` require explicit opt-in via
//   `WAHA_QUAL_AUTHORIZED=true` and environment-supplied authorized OnflowLabs
//   test identifiers (never hardcoded).

import {
  InMemoryWebhookSecretResolver,
  validateWahaAdapterConfig,
} from '../../src/modules/messaging/adapters/out/waha/waha-config.js';
import { WahaHttpClient } from '../../src/modules/messaging/adapters/out/waha/waha-http.client.js';
import { WahaMessagingTransportAdapter } from '../../src/modules/messaging/adapters/out/waha/waha-messaging-transport.adapter.js';
import {
  WAHA_LOCAL_IMAGE_PIN,
  WAHA_PINNED_ENGINE,
  WAHA_PINNED_VERSION,
} from '../../src/modules/messaging/adapters/out/waha/waha-pinning.js';
import { WahaPresenceAdapter } from '../../src/modules/messaging/adapters/out/waha/waha-presence.adapter.js';
import { WahaSessionLifecycleAdapter } from '../../src/modules/messaging/adapters/out/waha/waha-session-lifecycle.adapter.js';
import type { TrustedConnectionAssignment } from '../../src/modules/messaging/application/ports/index.js';
import { WahaQualificationWebhookReceiver } from './waha-webhook-receiver.js';

type RunnerMode = 'preflight' | 'session-setup' | 'probe';

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parseMode(argv: readonly string[]): RunnerMode {
  const arg = argv.find((entry) => entry.startsWith('--mode='));
  const value = arg?.slice('--mode='.length) ?? 'preflight';
  if (value === 'preflight' || value === 'session-setup' || value === 'probe') {
    return value;
  }
  throw new Error(
    `Unsupported --mode=${value}. Expected preflight | session-setup | probe.`,
  );
}

async function runPreflight(httpClient: WahaHttpClient): Promise<void> {
  const versionRes = await httpClient.requestJson({
    method: 'GET',
    path: '/api/version',
  });
  if (versionRes.kind !== 'http' || versionRes.status !== 200) {
    throw new Error(
      `WAHA preflight /api/version failed: ${JSON.stringify(versionRes)}`,
    );
  }
  const payload = versionRes.body as Record<string, unknown> | undefined;
  const version = typeof payload?.version === 'string' ? payload.version : '';
  const engine = typeof payload?.engine === 'string' ? payload.engine : '';

  console.log(
    JSON.stringify(
      {
        mode: 'preflight',
        expected: {
          version: WAHA_PINNED_VERSION,
          engine: WAHA_PINNED_ENGINE,
          localImagePin: WAHA_LOCAL_IMAGE_PIN,
        },
        observed: { version, engine },
        versionMatches: version === WAHA_PINNED_VERSION,
        engineMatches: engine.toUpperCase() === WAHA_PINNED_ENGINE,
      },
      null,
      2,
    ),
  );
}

async function main(): Promise<void> {
  const mode = parseMode(process.argv.slice(2));
  const baseUrl = process.env.WAHA_QUAL_BASE_URL ?? 'http://127.0.0.1:3100';
  const apiKey = requireEnv('WAHA_QUAL_API_KEY');
  const webhookCallbackUrl =
    process.env.WAHA_QUAL_WEBHOOK_CALLBACK_URL ??
    'http://host.docker.internal:3199/webhooks/waha';

  const config = validateWahaAdapterConfig({
    baseUrl,
    apiKey,
    webhookCallbackUrl,
    enableMessageStorage: true,
  });
  const httpClient = new WahaHttpClient({ config });

  if (mode === 'preflight') {
    await runPreflight(httpClient);
    return;
  }

  if (process.env.WAHA_QUAL_AUTHORIZED !== 'true') {
    throw new Error(
      'Refusing to run live WhatsApp qualification without WAHA_QUAL_AUTHORIZED=true.',
    );
  }

  const sessionName = process.env.WAHA_QUAL_SESSION ?? 'onflow-qual-1';
  const webhookSecret = requireEnv('WAHA_QUAL_WEBHOOK_HMAC_SECRET');
  const receiverPort = Number(process.env.WAHA_QUAL_RECEIVER_PORT ?? '3199');
  const receiverHost = process.env.WAHA_QUAL_RECEIVER_HOST ?? '0.0.0.0';

  const assignment: TrustedConnectionAssignment = {
    status: 'active',
    tenantId: 'tenant-onflow-qual',
    connectionId: 'conn-onflow-qual-1',
    providerInstanceKey: sessionName,
  };
  const credential = { credentialRef: 'qual-hmac-v1' };
  const secretResolver = new InMemoryWebhookSecretResolver([
    {
      credentialRef: credential.credentialRef,
      providerInstanceKey: sessionName,
      connectionId: assignment.connectionId,
      secret: { activeKey: webhookSecret },
    },
  ]);

  const transport = new WahaMessagingTransportAdapter({
    config,
    httpClient,
    secretResolver,
  });
  const lifecycle = new WahaSessionLifecycleAdapter({
    config,
    httpClient,
    secretResolver,
  });
  const presence = new WahaPresenceAdapter({ config, httpClient });

  if (mode === 'session-setup') {
    const receiver = new WahaQualificationWebhookReceiver({
      transport,
      assignment,
      credential,
      host: receiverHost,
      port: receiverPort,
    });
    const listening = await receiver.start();
    try {
      const ensured = await lifecycle.ensureInstance({
        tenantId: assignment.tenantId,
        connectionId: assignment.connectionId,
        providerInstanceKey: sessionName,
        webhookCredentialRef: credential,
      });
      const status = await lifecycle.readConnection({
        tenantId: assignment.tenantId,
        connectionId: assignment.connectionId,
        providerInstanceKey: sessionName,
      });
      const qr = await lifecycle.readQr({
        tenantId: assignment.tenantId,
        connectionId: assignment.connectionId,
        providerInstanceKey: sessionName,
      });

      console.log(
        JSON.stringify(
          {
            mode: 'session-setup',
            receiverListeningOn: listening.url,
            ensured,
            status,
            qrKind: qr.kind,
            hasQrData:
              qr.kind === 'challenge' && qr.challenge.qrData.length > 0,
          },
          null,
          2,
        ),
      );
    } finally {
      await receiver.stop();
    }
    return;
  }

  // `probe` executes a single controlled outbound text + recoverStatus + optional
  // presence probe against an explicitly authorized test chat JID.
  const authorizedRecipientJid = requireEnv('WAHA_QUAL_TEST_CHAT_JID');
  const correlationRef = `qual-probe-${Date.now()}`;

  const sendOutcome = await transport.sendText({
    tenantId: assignment.tenantId,
    connectionId: assignment.connectionId,
    providerInstanceKey: sessionName,
    conversationId: 'qual-conv-1',
    dispatchId: correlationRef,
    attemptId: `${correlationRef}-att-1`,
    correlationRef,
    recipientExternalId: authorizedRecipientJid,
    text: `[INT-Q-05] Agendoxa WAHA/GOWS qualification probe (${correlationRef})`,
    authorizationRevision: 'qual-rev-1',
  });

  const recovered =
    sendOutcome.kind === 'accepted'
      ? await transport.recoverStatus({
          tenantId: assignment.tenantId,
          connectionId: assignment.connectionId,
          providerInstanceKey: sessionName,
          correlationRef,
          providerMessageId: sendOutcome.providerMessageId,
        })
      : undefined;

  const typingStart = await presence.startTyping({
    tenantId: assignment.tenantId,
    connectionId: assignment.connectionId,
    providerInstanceKey: sessionName,
    chatExternalId: authorizedRecipientJid,
  });
  const typingStop = await presence.stopTyping({
    tenantId: assignment.tenantId,
    connectionId: assignment.connectionId,
    providerInstanceKey: sessionName,
    chatExternalId: authorizedRecipientJid,
  });

  console.log(
    JSON.stringify(
      {
        mode: 'probe',
        sendOutcomeKind: sendOutcome.kind,
        recovered,
        typingStart,
        typingStop,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
