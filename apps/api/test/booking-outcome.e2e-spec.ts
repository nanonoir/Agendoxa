import { readFileSync } from 'node:fs';
import { bookingDetailSchema, type BookingStatus } from '@agendoxa/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  BOOKING_OUTCOME_CONTEXT,
  BOOKING_OUTCOME_DETAIL,
  BookingOutcomeController,
} from '../src/modules/bookings/adapters/in/http/booking-outcome.controller.js';
import type { BookingOutcomeRepository } from '../src/modules/bookings/application/ports/booking-outcome-repository.js';
import { BookingOutcomes } from '../src/modules/bookings/application/use-cases/booking-outcomes.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import {
  HTTP_IDEMPOTENCY,
  type IdempotentCommand,
} from '../src/platform/http/idempotency/index.js';
import {
  FakePermissionChecker,
  memberContext,
} from './doubles/tenant-context.double.js';
import { RecordingTransactionRunner } from './doubles/transaction-runner.double.js';

const { responses } = JSON.parse(
  readFileSync(
    new URL(
      '../../../packages/shared/fixtures/booking-outcomes.examples.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { responses: { completed: { value: unknown } } };
const detail = bookingDetailSchema.parse(responses.completed.value);
const bookingId = detail.booking.id;
const member = memberContext();
const path = `/api/v1/tenants/${member.tenantId}/bookings/${bookingId}`;

describe('CRM outcome HTTP contract', () => {
  let app: INestApplication<App>;
  let status: BookingStatus;
  let now: Date;
  const permissions = new FakePermissionChecker([
    'bookings.record_outcome',
    'bookings.correct_outcome',
  ]);
  const transactions = new RecordingTransactionRunner();
  const lock = vi.fn<BookingOutcomeRepository['lock']>(async () => ({
    status,
    claim: {
      id: bookingId,
      startAt: new Date(detail.booking.startAt),
      status: status === 'CONFIRMED' ? 'ACTIVE' : 'CLOSED',
    },
  }));
  const save = vi.fn<BookingOutcomeRepository['save']>(
    async (_scope, update) => {
      status = update.outcome;
    },
  );
  const get = vi.fn(
    async (
      _context: typeof member,
      _bookingId: string,
      scope: Parameters<BookingOutcomeRepository['lock']>[0],
    ) => {
      transactions.use(scope, 'booking outcome detail', member.tenantId);
      return { ...detail, booking: { ...detail.booking, status } };
    },
  );

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [BookingOutcomeController],
      providers: [
        {
          provide: BookingOutcomes,
          useValue: new BookingOutcomes(
            permissions,
            transactions,
            { lock, save },
            () => now,
          ),
        },
        {
          provide: BOOKING_OUTCOME_CONTEXT,
          useValue: { resolve: async () => member },
        },
        { provide: BOOKING_OUTCOME_DETAIL, useValue: { get } },
        {
          provide: HTTP_IDEMPOTENCY,
          useValue: {
            async execute(command: IdempotentCommand) {
              await command.authorize();
              expect(command.request.key).toBe('booking-outcome-example');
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
    app = moduleRef.createNestApplication();
    configureHttp(app);
    await app.init();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    permissions.checks.length = 0;
    status = 'CONFIRMED';
    now = new Date('2026-12-12T13:15:00Z');
  });

  afterAll(async () => app?.close());

  const submit = (action: string, body: object) =>
    request(app.getHttpServer())
      .post(`${path}/${action}`)
      .set('Idempotency-Key', 'booking-outcome-example')
      .send(body);

  it('composes detail in each write transaction and checks its own permission', async () => {
    const record = await submit('outcome', { outcome: 'NO_SHOW' })
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(record.body).toEqual({
      ...detail,
      booking: { ...detail.booking, status: 'NO_SHOW' },
    });
    const correction = await submit('outcome-correction', {
      outcome: 'COMPLETED',
      reason: 'The attendee arrived',
    }).expect(200);
    expect(correction.body).toEqual(detail);
    expect(permissions.checks.map(({ permission }) => permission)).toEqual([
      'bookings.record_outcome',
      'bookings.record_outcome',
      'bookings.correct_outcome',
      'bookings.correct_outcome',
    ]);
  });

  it('refuses premature outcomes and same-result corrections without writing', async () => {
    now = new Date('2026-12-12T13:14:59.999Z');
    const early = await submit('outcome', { outcome: 'NO_SHOW' }).expect(422);
    expect(early.body).toMatchObject({
      code: 'rule_violation',
      reason: 'too_early_for_outcome',
    });
    status = 'COMPLETED';
    const repeat = await submit('outcome-correction', {
      outcome: 'COMPLETED',
      reason: 'Repeat',
    }).expect(409);
    expect(repeat.body).toMatchObject({
      code: 'conflict',
      reason: 'state_changed',
    });
    expect(save).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('validates the reason and idempotency header at the edge', async () => {
    const blank = await submit('outcome-correction', {
      outcome: 'NO_SHOW',
      reason: ' \t ',
    }).expect(400);
    expect(blank.body).toMatchObject({
      code: 'validation',
      errors: [{ path: '/reason' }],
    });
    await request(app.getHttpServer())
      .post(`${path}/outcome`)
      .send({ outcome: 'COMPLETED' })
      .expect(400);
    expect(lock).not.toHaveBeenCalled();
  });

  it('rechecks correction permission inside the transaction before locking the booking', async () => {
    vi.spyOn(permissions, 'requireInScope').mockImplementationOnce(
      (scope, context, permission) =>
        new FakePermissionChecker(['bookings.record_outcome']).requireInScope(
          scope,
          context,
          permission,
        ),
    );
    const denied = await submit('outcome-correction', {
      outcome: 'NO_SHOW',
      reason: 'Attendance reviewed',
    }).expect(403);
    expect(denied.body).toMatchObject({
      code: 'forbidden',
      reason: 'missing_permission',
    });
    expect(lock).not.toHaveBeenCalled();
  });

  it('keeps both routes disabled without runtime Identity configuration', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register(null)],
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue({ close: async () => {} })
      .compile();
    const live = moduleRef.createNestApplication<INestApplication<App>>();
    try {
      configureHttp(live);
      await live.init();
      for (const action of ['outcome', 'outcome-correction']) {
        await request(live.getHttpServer())
          .post(`${path}/${action}`)
          .send({})
          .expect(404);
      }
    } finally {
      await live.close();
    }
  });
});
