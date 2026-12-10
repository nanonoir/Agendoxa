import { readFileSync } from 'node:fs';
import { bookingDetailSchema } from '@agendoxa/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import type { BookingCancellation } from '../src/modules/bookings/contracts/booking-cancellation.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import {
  HTTP_IDEMPOTENCY,
  type IdempotentCommand,
} from '../src/platform/http/idempotency/index.js';
import {
  BookingCancellationController,
  CANCELLATION_BOOKING_DETAIL,
  CANCELLATION_REQUEST_CONTEXT,
} from '../src/workflows/adapters/in/http/booking-cancellation.controller.js';
import { CancelBooking } from '../src/workflows/application/use-cases/cancel-booking.js';
import {
  FakePermissionChecker,
  memberContext,
} from './doubles/tenant-context.double.js';
import { RecordingTransactionRunner } from './doubles/transaction-runner.double.js';

const fixture = JSON.parse(
  readFileSync(
    new URL(
      '../../../packages/shared/fixtures/booking-changes.examples.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { valid: { cancelSuccess: { value: unknown } } };
const detail = bookingDetailSchema.parse(fixture.valid.cancelSuccess.value);
const bookingId = detail.booking.id;
const resourceId = detail.booking.resource.id;
const member = memberContext();
const path = `/api/v1/tenants/${member.tenantId}/bookings/${bookingId}/cancel`;

describe('CRM cancellation HTTP contract', () => {
  let app: INestApplication<App>;
  const permissions = new FakePermissionChecker(['bookings.cancel']);
  const transactions = new RecordingTransactionRunner();
  const lock = vi.fn<BookingCancellation['lock']>(async () => ({
    id: bookingId,
    customerId: detail.booking.customer.id,
    serviceId: detail.booking.service.id,
    agreedPrice: detail.booking.agreedPrice,
    depositException: false,
    status: 'CONFIRMED',
    holdExpiresAt: null,
    requiredDeposit: null,
    noticeMinutes: detail.noticeMinutes,
    depositRefundPolicy: 'NO_MONEY_BACK',
    claim: {
      id: bookingId,
      resourceId,
      startAt: new Date(detail.booking.startAt),
      endAt: new Date(detail.booking.endAt),
      status: 'ACTIVE',
    },
  }));
  const cancel = vi.fn<BookingCancellation['cancel']>(
    async (scope, { tenantId }) => {
      transactions.use(scope, 'booking cancellation', tenantId);
    },
  );
  const result = vi.fn(
    (
      _context: typeof member,
      _bookingId: string,
      scope: Parameters<BookingCancellation['lock']>[0],
    ) => {
      transactions.use(scope, 'cancelled booking detail', member.tenantId);
      return Promise.resolve(detail);
    },
  );

  beforeAll(async () => {
    const testingModule = await Test.createTestingModule({
      controllers: [BookingCancellationController],
      providers: [
        {
          provide: CancelBooking,
          useValue: new CancelBooking(
            permissions,
            transactions,
            { lock, cancel },
            async () => false,
            () => new Date('2026-12-15T13:00:00Z'),
          ),
        },
        {
          provide: CANCELLATION_REQUEST_CONTEXT,
          useValue: { resolve: async () => member },
        },
        { provide: CANCELLATION_BOOKING_DETAIL, useValue: { get: result } },
        {
          provide: HTTP_IDEMPOTENCY,
          useValue: {
            async execute(command: IdempotentCommand) {
              await command.authorize();
              expect(command.request.key).toBe('booking-cancel-http-example');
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
      ],
    }).compile();
    app = testingModule.createNestApplication();
    configureHttp(app);
    await app.init();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    transactions.events.length = 0;
  });

  afterAll(async () => app?.close());

  const submit = (body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post(path)
      .set('Idempotency-Key', 'booking-cancel-http-example')
      .send(body);

  it('returns the stored-policy warning, then composes detail in the accepted cancellation transaction', async () => {
    const expectedSourceSlot = { resourceId, startAt: detail.booking.startAt };
    const warning = await submit({
      cause: 'CUSTOMER_REQUEST',
      expectedSourceSlot,
    }).expect(422);
    expect(warning.body).toMatchObject({
      code: 'rule_violation',
      reason: 'late_change_requires_acceptance',
      lateChange: {
        noticeMinutes: detail.noticeMinutes,
        startAt: '2026-12-15T14:00:00.000Z',
        depositRefundPolicy: 'NO_MONEY_BACK',
      },
    });
    expect(cancel).not.toHaveBeenCalled();
    expect(result).not.toHaveBeenCalled();
    const response = await submit({
      cause: 'CUSTOMER_REQUEST',
      expectedSourceSlot,
      acceptLateConsequence: true,
    })
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(response.body).toEqual(detail);
    expect(permissions.checks.at(-1)?.permission).toBe('bookings.cancel');
  });

  it('maps a stale origin to 409 without booking detail', async () => {
    const stale = await submit({
      cause: 'CUSTOMER_REQUEST',
      expectedSourceSlot: { resourceId, startAt: '2026-12-15T13:00:00Z' },
    }).expect(409);
    expect(stale.body).toMatchObject({
      code: 'conflict',
      reason: 'state_changed',
    });
    expect(cancel).not.toHaveBeenCalled();
    expect(result).not.toHaveBeenCalled();
  });

  it('returns 400 for a blank operational reason before invoking the command', async () => {
    const invalid = await submit({
      cause: 'BUSINESS_OPERATIONAL',
      reason: '  ',
    }).expect(400);
    expect(invalid.body).toMatchObject({
      code: 'validation',
      errors: [{ path: '/reason' }],
    });
    expect(lock).not.toHaveBeenCalled();
  });

  it.each([
    ['', false],
    ['', true],
    [' \t ', false],
    [' \t ', true],
  ])(
    'rejects Admin reason %j with acceptLateConsequence=%s before writing',
    async (reason, acceptLateConsequence) => {
      const invalid = await submit({
        cause: 'CUSTOMER_REQUEST',
        adminException: { reason },
        acceptLateConsequence,
      }).expect(400);
      expect(invalid.body).toMatchObject({
        code: 'validation',
        errors: [{ path: '/adminException/reason' }],
      });
      expect(lock).not.toHaveBeenCalled();
    },
  );

  it('keeps cancellation disabled without runtime Identity configuration', async () => {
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
      await request(live.getHttpServer())
        .post(path)
        .send({ cause: 'CUSTOMER_REQUEST' })
        .expect(404);
    } finally {
      await live.close();
    }
  });
});
