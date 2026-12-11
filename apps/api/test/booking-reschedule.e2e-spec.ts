import { readFileSync } from 'node:fs';
import { rescheduleResultSchema } from '@agendoxa/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import {
  HTTP_IDEMPOTENCY,
  type IdempotentCommand,
} from '../src/platform/http/idempotency/index.js';
import { CANCELLATION_REQUEST_CONTEXT } from '../src/workflows/adapters/in/http/booking-cancellation.controller.js';
import { BookingRescheduleController } from '../src/workflows/adapters/in/http/booking-reschedule.controller.js';
import { BookingMutationRefused } from '../src/workflows/application/use-cases/recorded-booking-change.js';
import { RescheduleBooking } from '../src/workflows/application/use-cases/reschedule-booking.js';
import { memberContext } from './doubles/tenant-context.double.js';
import { RecordingTransactionRunner } from './doubles/transaction-runner.double.js';

const fixtures = JSON.parse(
  readFileSync(
    new URL(
      '../../../packages/shared/fixtures/booking-changes.examples.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { valid: { rescheduleSuccess: { value: unknown } } };
const result = rescheduleResultSchema.parse(
  fixtures.valid.rescheduleSuccess.value,
);
const member = memberContext();
const path = `/api/v1/tenants/${member.tenantId}/bookings/${result.booking.booking.id}/reschedule`;
const expectedSourceSlot = {
  resourceId: result.previousSlot.resourceId,
  startAt: result.previousSlot.startAt,
};
const command = {
  cause: 'CUSTOMER_REQUEST',
  startAt: result.booking.booking.startAt,
  expectedSourceSlot,
};

describe('CRM reschedule HTTP contract', () => {
  let app: INestApplication<App>;
  const executeCrm = vi.fn<RescheduleBooking['executeCrmInScope']>();
  const transactions = new RecordingTransactionRunner();
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [BookingRescheduleController],
      providers: [
        {
          provide: RescheduleBooking,
          useValue: {
            executeCrmInScope: executeCrm,
            requireCrmReschedule: () => Promise.resolve(),
            requireCrmRescheduleInScope: () => Promise.resolve(),
          },
        },
        {
          provide: HTTP_IDEMPOTENCY,
          useValue: {
            async execute(command: IdempotentCommand) {
              await command.authorize();
              expect(command.request.key).toBe('reschedule-test-example');
              return transactions.runInTenant(
                command.context.tenantId,
                async (scope) => {
                  await command.authorizeInScope(scope);
                  return command.run(scope);
                },
              );
            },
          },
        },
        {
          provide: CANCELLATION_REQUEST_CONTEXT,
          useValue: { resolve: async () => member },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    configureHttp(app);
    await app.init();
  });
  afterAll(async () => app?.close());

  const submit = (body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post(path)
      .set('Idempotency-Key', 'reschedule-test-example')
      .send(body);

  it('passes the source precondition and returns the published response', async () => {
    executeCrm.mockResolvedValueOnce(result);
    const response = await submit(command)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(response.body).toEqual(result);
    expect(executeCrm).toHaveBeenLastCalledWith(
      expect.any(Object),
      member,
      result.booking.booking.id,
      command,
    );
  });

  it('maps slot conflicts, stale source and late warnings to the published problem reasons', async () => {
    for (const reason of ['state_changed', 'slot_unavailable']) {
      executeCrm.mockRejectedValueOnce(
        new BookingMutationRefused('conflict', reason),
      );
      const response = await submit(command).expect(409);
      expect(response.body).toMatchObject({ code: 'conflict', reason });
    }
    const lateChange = {
      noticeMinutes: 600,
      startAt: expectedSourceSlot.startAt,
      depositRefundPolicy: null,
    };
    executeCrm.mockRejectedValueOnce(
      new BookingMutationRefused(
        'rule_violation',
        'late_change_requires_acceptance',
        lateChange,
      ),
    );
    const response = await submit(command).expect(422);
    expect(response.body).toMatchObject({
      code: 'rule_violation',
      reason: 'late_change_requires_acceptance',
      lateChange,
    });
  });

  it('rejects invalid input without calling the workflow', async () => {
    executeCrm.mockClear();
    await submit({
      ...command,
      expectedSourceSlot: { startAt: expectedSourceSlot.startAt },
    }).expect(400);
    expect(executeCrm).not.toHaveBeenCalled();
  });

  it('keeps reschedule disabled without runtime Identity configuration', async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule.register(null)],
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue({ close: () => Promise.resolve() })
      .compile();
    const live = module.createNestApplication<INestApplication<App>>();
    try {
      configureHttp(live);
      await live.init();
      await request(live.getHttpServer()).post(path).send(command).expect(404);
    } finally {
      await live.close();
    }
  });
});
