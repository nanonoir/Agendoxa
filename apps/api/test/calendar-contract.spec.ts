import { readFileSync } from 'node:fs';
import * as shared from '@agendoxa/shared';

const record = (name: string): Record<string, { value: unknown }> =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../packages/shared/fixtures/${name}.json`,
        import.meta.url,
      ),
      'utf8',
    ),
  );

describe('CAT-02 HTTP contracts', () => {
  const friday = {
    weekday: 'FRIDAY',
    startTime: '22:00',
    endTime: '24:00',
  };
  const saturday = {
    weekday: 'SATURDAY',
    startTime: '00:00',
    endTime: '02:00',
  };
  const monday = (startTime: string, endTime: string) => ({
    weekday: 'MONDAY' as const,
    startTime,
    endTime,
  });
  const calendarId = 'c5e8a2d4-9f1b-4c7e-a3d6-2b8f5e1a9c4d';
  const from = '2026-12-14T23:00:00Z';
  const to = '2026-12-15T00:00:00.001Z';

  it('accepts an overnight split and adjacent same-day ranges in any input order', () => {
    const rules = {
      rules: [
        { ...saturday, startTime: '02:00', endTime: '03:00' },
        friday,
        saturday,
      ],
    };
    expect(shared.weeklyRulesSchema.parse(rules)).toEqual(rules);
    expect(shared.weeklyRulesSchema.parse({ rules: [] })).toEqual({
      rules: [],
    });
  });

  it('reports both weekly rules nested inside a longer one', () => {
    const rules = [
      monday('09:00', '18:00'),
      monday('10:00', '11:00'),
      monday('12:00', '13:00'),
    ];
    const result = shared.weeklyRulesSchema.safeParse({ rules });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ path }) => path)).toEqual([
      ['rules', 1, 'startTime'],
      ['rules', 2, 'startTime'],
    ]);
  });

  it('uses original indices for unsorted overlaps and compares rules on the same weekday', () => {
    const rules = Object.freeze([
      monday('12:00', '13:00'),
      monday('09:00', '18:00'),
      { ...monday('10:00', '11:00'), weekday: 'TUESDAY' as const },
      monday('10:00', '11:00'),
    ]);
    expect(shared.findOverlappingWeeklyRuleIndexes(rules)).toEqual([3, 0]);
    const result = shared.weeklyRulesSchema.safeParse({ rules });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ path }) => path)).toEqual([
      ['rules', 3, 'startTime'],
      ['rules', 0, 'startTime'],
    ]);
  });

  it('rejects 24:00 as a start after a rule that ends at midnight', () => {
    const result = shared.weeklyRulesSchema.safeParse({
      rules: [friday, { ...saturday, startTime: '24:00' }],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ path }) => path)).toContainEqual([
      'rules',
      1,
      'startTime',
    ]);
  });

  it('rejects overlapping rules that both end at 24:00', () => {
    const result = shared.weeklyRulesSchema.safeParse({
      rules: [monday('23:00', '24:00'), monday('23:30', '24:00')],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ path }) => path)).toEqual([
      ['rules', 1, 'startTime'],
    ]);
  });

  it('rejects every repetition of the same weekly rule', () => {
    const rule = monday('09:00', '12:00');
    const result = shared.weeklyRulesSchema.safeParse({
      rules: [rule, rule, rule],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ path }) => path)).toEqual([
      ['rules', 1, 'startTime'],
      ['rules', 2, 'startTime'],
    ]);
  });

  it.each(
    [
      [{ ...friday, endTime: '02:00' }],
      [{ ...friday, endTime: '24:01' }],
      [{ ...friday, hidden: true }],
      Array.from({ length: 71 }, () => friday),
    ].map((rules) => ({ rules })),
  )('rejects invalid weekly rules %#', ({ rules }) => {
    expect(shared.weeklyRulesSchema.safeParse({ rules }).success).toBe(false);
  });

  it('validates the optional calendar filter and strict UTC bounds', () => {
    const query = { from, to, calendarId };
    expect(shared.availabilityExceptionsQuerySchema.parse(query)).toEqual(
      query,
    );
    expect(
      shared.availabilityExceptionsQuerySchema.parse({ from, to }),
    ).toEqual({ from, to });
    for (const bad of [
      { ...query, calendarId: '' },
      { ...query, to: from },
      { ...query, from: '2026-12-14T23:00:00+00:00' },
      { ...query, to: '2026-12-15T00:00:00.0001Z' },
    ]) {
      expect(
        shared.availabilityExceptionsQuerySchema.safeParse(bad).success,
      ).toBe(false);
    }
  });

  it('accepts missing or null reasons and rejects submitted authors and empty intervals', () => {
    const body = { calendarId, kind: 'BLOCK', startAt: from, endAt: to };
    const schema = shared.createAvailabilityExceptionRequestSchema;
    expect(schema.parse(body)).toEqual(body);
    expect(schema.parse({ ...body, reason: null })).toEqual({
      ...body,
      reason: null,
    });
    expect(schema.safeParse({ ...body, endAt: from }).success).toBe(false);
    expect(
      schema.safeParse({ ...body, createdByMembershipId: calendarId }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...body, reason: 'x'.repeat(501) }).success).toBe(
      false,
    );
    expect(schema.safeParse({ ...body, reason: 'x\0' }).success).toBe(false);
  });

  it('enforces calendar scope and the inclusive 31-day window query limit', () => {
    expect(
      shared.calendarSchema.safeParse({
        id: calendarId,
        scope: 'TENANT',
        resourceId: calendarId,
      }).success,
    ).toBe(false);
    expect(
      shared.calendarSchema.safeParse({
        id: calendarId,
        scope: 'RESOURCE',
        resourceId: null,
      }).success,
    ).toBe(false);
    const schema = shared.resourceWindowsQuerySchema;
    expect(
      schema.safeParse({ from: '2026-12-01', to: '2026-12-31' }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ from: '2026-12-31', to: '2026-12-31' }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ from: '2026-12-01', to: '2027-01-01' }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ from: '2026-12-31', to: '2026-12-01' }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ from: '2026-02-29', to: '2026-03-01' }).success,
    ).toBe(false);
  });

  it('validates every exported payload fixture', () => {
    const fixtures = record('catalog-calendars.examples');
    const schemas = {
      calendars: shared.calendarListSchema,
      customCalendar: shared.calendarSchema,
      weeklyRules: shared.weeklyRulesSchema,
      emptyWeeklyRules: shared.weeklyRulesSchema,
      createBlock: shared.createAvailabilityExceptionRequestSchema,
      createOpening: shared.createAvailabilityExceptionRequestSchema,
      createdBlock: shared.availabilityExceptionSchema,
      createdOpening: shared.availabilityExceptionSchema,
      exceptions: shared.availabilityExceptionListSchema,
      emptyExceptions: shared.availabilityExceptionListSchema,
      inheritedWindows: shared.resourceWindowsSchema,
      customWindows: shared.resourceWindowsSchema,
      emptyWindows: shared.resourceWindowsSchema,
      calendarHasExceptions: shared.problemSchema,
      openingInUse: shared.problemSchema,
      idempotencyKeyReused: shared.problemSchema,
      idempotencyRequestInProgress: shared.problemSchema,
      invalidWeeklyRules: shared.problemSchema,
    };
    expect(Object.keys(fixtures).sort()).toEqual(Object.keys(schemas).sort());
    for (const [key, schema] of Object.entries(schemas)) {
      expect(schema.parse(fixtures[key].value), key).toEqual(
        fixtures[key].value,
      );
    }
  });

  it('pairs agenda resources with the calendar fixture for tenant-opening placement', () => {
    const agenda = JSON.parse(
      readFileSync(
        new URL(
          '../../../packages/shared/fixtures/agenda.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as { agenda: unknown };
    const view = shared.agendaViewSchema.parse(agenda.agenda);
    const { items } = shared.calendarListSchema.parse(
      record('catalog-calendars.examples').calendars.value,
    );
    const scopeByCalendar = new Map(
      items.map(({ id, resourceId }) => [id, resourceId]),
    );
    const customResources = new Set(
      items.flatMap(({ resourceId }) =>
        resourceId === null ? [] : [resourceId],
      ),
    );

    for (const exception of view.exceptions) {
      expect(scopeByCalendar.get(exception.calendarId)).toBe(
        exception.resourceId,
      );
    }
    expect(
      view.exceptions.some(
        ({ kind, resourceId }) => kind === 'OPENING' && resourceId === null,
      ),
    ).toBe(true);
    expect(
      view.resources.filter(({ id }) => customResources.has(id)),
    ).toHaveLength(1);
    expect(
      view.resources.filter(({ id }) => !customResources.has(id)),
    ).toHaveLength(2);
  });
});
