import { readFileSync } from 'node:fs';
import { confirmedCrmBookingWithoutDepositSchema } from '@agendoxa/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import { BookingSelectionError } from '../src/modules/bookings/contracts/crm-booking-occupancy.js';
import { BookingChangeError } from '../src/modules/bookings/contracts/booking-change-error.js';
import { BookingCustomerRefused } from '../src/modules/customers/contracts/crm-booking-customers.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import { CANCELLATION_REQUEST_CONTEXT } from '../src/workflows/adapters/in/http/booking-cancellation.controller.js';
import { RemainderWalkInController } from '../src/workflows/adapters/in/http/remainder-walk-in.controller.js';
import { CreateRemainderWalkIn } from '../src/workflows/application/use-cases/create-remainder-walk-in.js';
import { memberContext } from './doubles/tenant-context.double.js';

const fixture = JSON.parse(
  readFileSync(
    new URL(
      '../../../packages/shared/fixtures/booking-outcomes.examples.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  bookingId: string;
  walkInRequests: { newCustomerWithoutPhone: { value: object } };
  responses: { walkIn: { value: unknown } };
};
const input = fixture.walkInRequests.newCustomerWithoutPhone.value;
const detail = confirmedCrmBookingWithoutDepositSchema.parse(
  fixture.responses.walkIn.value,
);
const member = memberContext();
const path = `/api/v1/tenants/${member.tenantId}/bookings/${fixture.bookingId}/remainder-walk-ins`;

describe('test-only CRM remainder walk-in route', () => {
  let app: INestApplication<App>;
  const execute = vi.fn<CreateRemainderWalkIn['execute']>();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [RemainderWalkInController],
      providers: [
        { provide: CreateRemainderWalkIn, useValue: { execute } },
        {
          provide: CANCELLATION_REQUEST_CONTEXT,
          useValue: { resolve: async () => member },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    configureHttp(app);
    await app.init();
  });
  beforeEach(() => execute.mockReset());
  afterAll(async () => app?.close());

  const submit = (body: object = input) =>
    request(app.getHttpServer())
      .post(path)
      .set('Idempotency-Key', 'crm-remainder-walk-in-test')
      .send(body);

  it('accepts the shared request and returns the new booking detail as 201', async () => {
    execute.mockResolvedValueOnce(detail);
    const result = await submit()
      .expect(201)
      .expect('Cache-Control', 'no-store');
    expect(result.body).toEqual(detail);
    expect(execute).toHaveBeenCalledWith(member, fixture.bookingId, input);
  });

  it('validates the POST key and rejects a client-supplied resource', async () => {
    await request(app.getHttpServer()).post(path).send(input).expect(400);
    await submit({ ...input, resourceId: detail.booking.resource.id }).expect(
      400,
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects a null character in the attendee name before attempting a write', async () => {
    const result = await submit({ ...input, attendeeName: 'Ana\u0000' }).expect(
      400,
    );
    expect(result.body).toMatchObject({
      code: 'validation',
      errors: [{ path: '/attendeeName' }],
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    'not_in_private_remainder',
    'customer_blocked_requires_acknowledgement',
    'deposit_required',
    'incompatible_resource',
  ] as const)('maps %s to a 422 rule violation', async (reason) => {
    const error =
      reason === 'incompatible_resource'
        ? new BookingSelectionError(reason)
        : new BookingChangeError(reason);
    execute.mockRejectedValueOnce(error);
    const result = await submit().expect(422);
    expect(result.body).toMatchObject({ code: 'rule_violation', reason });
  });

  it('maps a duplicate phone to 409 and hides missing customers behind 404', async () => {
    execute.mockRejectedValueOnce(
      new BookingCustomerRefused('phone_already_registered'),
    );
    const duplicate = await submit().expect(409);
    expect(duplicate.body).toMatchObject({
      code: 'conflict',
      reason: 'phone_already_registered',
    });
    execute.mockRejectedValueOnce(new BookingCustomerRefused('not_found'));
    const missing = await submit().expect(404);
    expect(missing.body).toMatchObject({ code: 'not_found' });
    expect(missing.body).not.toHaveProperty('reason');
  });

  it('keeps the route out of AppModule', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue({ close: async () => {} })
      .compile();
    const live = moduleRef.createNestApplication<INestApplication<App>>();
    try {
      configureHttp(live);
      await live.init();
      await request(live.getHttpServer()).post(path).send(input).expect(404);
    } finally {
      await live.close();
    }
  });
});
