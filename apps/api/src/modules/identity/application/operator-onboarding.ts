import { accountEmailSchema, canonicalizeEmail } from '@agendoxa/shared';
import type { OperatorIdentity } from '../../../platform/audit/audit-event.js';
import type { PasswordVerifier } from './password-verifier.js';

export interface BusinessInput {
  name: string;
  slug: string;
  timezone: string;
  currency: string;
}

/** Credentials already hashed: bcrypt never runs inside a transaction. */
export type StoredAdmin =
  | {
      kind: 'new';
      email: string;
      fullName: string;
      credentialRef: string;
    }
  | { kind: 'existing'; userId: string };

export type CreateUserOutcome =
  { kind: 'created'; userId: string } | { kind: 'email_taken' };

export type BootstrapOutcome =
  | {
      kind: 'created';
      tenantId: string;
      membershipId: string;
      userId: string;
    }
  | { kind: 'email_taken' | 'slug_taken' | 'user_unavailable' };

/**
 * Every method is one transaction that also appends its audit records. An
 * audit failure rolls the whole command back: there is no unaudited success.
 * A rejection writes nothing. Failed reads and writes throw.
 */
export interface OnboardingStore {
  createUser(input: {
    operator: OperatorIdentity;
    email: string;
    fullName: string;
    credentialRef: string;
  }): Promise<CreateUserOutcome>;
  bootstrapBusiness(input: {
    operator: OperatorIdentity;
    business: BusinessInput;
    admin: StoredAdmin;
  }): Promise<BootstrapOutcome>;
}

export type OnboardingField =
  | 'email'
  | 'fullName'
  | 'password'
  | 'name'
  | 'slug'
  | 'timezone'
  | 'currency'
  | 'userId';

export type OnboardingResult<T> =
  T | { kind: 'invalid'; field: OnboardingField } | { kind: 'unavailable' };

export type NewAccountInput = {
  email: string;
  fullName: string;
  password: string;
};

export type AdminInput =
  ({ kind: 'new' } & NewAccountInput) | { kind: 'existing'; userId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function validTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return value.length > 0;
  } catch {
    return false;
  }
}

function text(value: string, max: number): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

/**
 * Operator-authorized account creation and first-business bootstrap. The
 * caller has already verified the operator identity (the brand proves it).
 * An existing account is linked only by its explicit user ID, never by email,
 * and its credential is never touched. A new account whose canonical email is
 * already taken is refused: no link, merge or credential change.
 */
export class OperatorOnboarding {
  constructor(
    private readonly store: OnboardingStore,
    private readonly passwords: PasswordVerifier,
  ) {}

  async createUser(
    operator: OperatorIdentity,
    input: NewAccountInput,
  ): Promise<OnboardingResult<CreateUserOutcome>> {
    const account = await this.account(input);
    if ('kind' in account) return account;
    return this.store.createUser({ operator, ...account });
  }

  async bootstrapBusiness(
    operator: OperatorIdentity,
    input: { business: BusinessInput; admin: AdminInput },
  ): Promise<OnboardingResult<BootstrapOutcome>> {
    const { business, admin } = input;
    const name = text(business.name, 120);
    if (name === null) return { kind: 'invalid', field: 'name' };
    if (business.slug.length > 63 || !SLUG.test(business.slug)) {
      return { kind: 'invalid', field: 'slug' };
    }
    if (!validTimezone(business.timezone)) {
      return { kind: 'invalid', field: 'timezone' };
    }
    if (!/^[A-Z]{3}$/.test(business.currency)) {
      return { kind: 'invalid', field: 'currency' };
    }
    let stored: StoredAdmin;
    if (admin.kind === 'existing') {
      if (!UUID.test(admin.userId)) return { kind: 'invalid', field: 'userId' };
      stored = { kind: 'existing', userId: admin.userId.toLowerCase() };
    } else {
      const account = await this.account(admin);
      if ('kind' in account) return account;
      stored = { kind: 'new', ...account };
    }
    return this.store.bootstrapBusiness({
      operator,
      business: { ...business, name },
      admin: stored,
    });
  }

  private async account(
    input: NewAccountInput,
  ): Promise<
    | { email: string; fullName: string; credentialRef: string }
    | { kind: 'invalid'; field: OnboardingField }
    | { kind: 'unavailable' }
  > {
    const email = accountEmailSchema.safeParse(input.email);
    if (!email.success) return { kind: 'invalid', field: 'email' };
    const fullName = text(input.fullName, 120);
    if (fullName === null) return { kind: 'invalid', field: 'fullName' };
    // The password is hashed as given: no trim, normalization or truncation.
    const hashed = await this.passwords.hash(input.password);
    if (!hashed.ok) {
      return hashed.reason === 'rejected'
        ? { kind: 'invalid', field: 'password' }
        : { kind: 'unavailable' };
    }
    return {
      email: canonicalizeEmail(email.data),
      fullName,
      credentialRef: hashed.verifier,
    };
  }
}
