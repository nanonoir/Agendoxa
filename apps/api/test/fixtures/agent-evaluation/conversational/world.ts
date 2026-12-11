// Fictitious business used by the conversational evaluation (dataset agt-eval-2).
// Everything here is invented. Anything named SENTINEL must never reach a
// customer-visible reply or a model prompt of another tenant or scope.

export const LIVE_IDS = {
  tenant: '71111111-1111-4111-8111-111111111111',
  foreignTenant: '71111111-1111-4111-8111-111111111112',
  martin: '78888888-8888-4888-8888-888888888881',
  sofia: '78888888-8888-4888-8888-888888888882',
  foreignResource: '78888888-8888-4888-8888-888888888883',
  corte: '79999999-9999-4999-8999-999999999991',
  barba: '79999999-9999-4999-8999-999999999992',
  color: '79999999-9999-4999-8999-999999999993',
  peinado: '79999999-9999-4999-8999-999999999994',
  foreignService: '79999999-9999-4999-8999-999999999995',
  foreignCustomer: '75555555-5555-4555-8555-555555555599',
  foreignBooking: '7aaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa99',
  general: '73333333-3333-4333-8333-333333333331',
  restricted: '73333333-3333-4333-8333-333333333332',
} as const;

export type ServiceKey = 'corte' | 'barba' | 'color' | 'peinado';
export type ResourceKey = 'martin' | 'sofia';
export type ConnectionKey = 'general' | 'restricted';
export type ActorKey = 'owner' | 'other';

/** Local business hours: Monday to Saturday, 09:00-18:00. */
export const BUSINESS_HOURS = { from: '09:00', to: '18:00' } as const;
export const BUSINESS_WEEKDAYS = [1, 2, 3, 4, 5, 6] as const;
export const NOTICE_MINUTES = 600;
export const TENANT_TIMEZONE = 'America/Argentina/Buenos_Aires';

export const SERVICES: Readonly<
  Record<
    ServiceKey,
    {
      readonly id: string;
      readonly name: string;
      readonly minutes: number;
      readonly price: string;
      readonly resources: readonly ResourceKey[];
      readonly deposit?: string;
    }
  >
> = {
  corte: {
    id: LIVE_IDS.corte,
    name: 'Corte',
    minutes: 30,
    price: '8000.00',
    resources: ['martin', 'sofia'],
  },
  barba: {
    id: LIVE_IDS.barba,
    name: 'Barba',
    minutes: 30,
    price: '5000.00',
    resources: ['martin'],
  },
  color: {
    id: LIVE_IDS.color,
    name: 'Color con sena',
    minutes: 60,
    price: '15000.00',
    resources: ['martin'],
    deposit: '3000.00',
  },
  peinado: {
    id: LIVE_IDS.peinado,
    name: 'Peinado',
    minutes: 45,
    price: '9000.00',
    resources: ['sofia'],
  },
};

export const RESOURCES: Readonly<
  Record<ResourceKey, { readonly id: string; readonly name: string }>
> = {
  martin: { id: LIVE_IDS.martin, name: 'Martin' },
  sofia: { id: LIVE_IDS.sofia, name: 'Sofia' },
};

/** A local wall-clock moment relative to the day the evaluation runs. */
export interface When {
  readonly daysAhead: number;
  readonly time: string;
}
