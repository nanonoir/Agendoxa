import type { ExternalSenderIdentity } from '../../src/modules/messaging/application/ports/messaging-transport.port.js';
import { CustomerIdentityDouble } from './customer-identity.double.js';

const tenantA = 'tenants-a';
const tenantB = 'tenants-b';
const phone = '+12025550110';
const otherPhone = '+12025550111';
const sender: ExternalSenderIdentity = {
  provider: 'WAHA',
  providerInstanceKey: 'test-installation',
  connectionId: 'connection-a',
  externalSenderId: 'opaque-lid',
};

function createDouble() {
  return new CustomerIdentityDouble([
    { id: 'crm-a', tenantId: tenantA, phone },
    { id: 'other-crm-a', tenantId: tenantA, phone: otherPhone },
    { id: 'crm-b', tenantId: tenantB, phone },
  ]);
}

describe('customer identity double', () => {
  it('reuses the CRM contact for verified evidence across connections in one tenant', () => {
    const customers = createDouble();
    const verified = { ...sender, verifiedPhoneE164: phone };

    expect(customers.resolve(tenantA, verified)).toBe('crm-a');
    expect(
      customers.resolve(tenantA, { ...verified, connectionId: 'connection-b' }),
    ).toBe('crm-a');
    expect(customers.resolve(tenantB, verified)).toBe('crm-b');
  });

  it('reuses a new verified phone in its tenant on another connection', () => {
    const customers = createDouble();
    const verified = { ...sender, verifiedPhoneE164: '+12025550112' };
    const customerId = customers.resolve(tenantA, verified);
    expect(
      customers.resolve(tenantA, { ...verified, connectionId: 'connection-b' }),
    ).toBe(customerId);
    expect(customers.resolve(tenantB, verified)).not.toBe(customerId);
  });

  it('keeps an unverified sender linked only within its conversation scope', () => {
    const customers = createDouble();

    const customerId = customers.resolve(tenantA, sender);
    expect(customerId).not.toBe('crm-a');
    expect(customers.resolve(tenantA, sender)).toBe(customerId);
    expect(
      customers.resolve(tenantA, { ...sender, connectionId: 'connection-b' }),
    ).not.toBe(customerId);
    expect(
      customers.resolve(tenantA, { ...sender, providerInstanceKey: 'other' }),
    ).not.toBe(customerId);
    expect(customers.resolve(tenantB, sender)).not.toBe(customerId);
  });

  it('retains a prior link and reports competing evidence without personal data', () => {
    const customers = createDouble();
    expect(
      customers.resolve(tenantA, { ...sender, verifiedPhoneE164: phone }),
    ).toBe('crm-a');

    expect(
      customers.resolve(tenantA, { ...sender, verifiedPhoneE164: otherPhone }),
    ).toBe('crm-a');
    expect(customers.resolve(tenantA, sender)).toBe('crm-a');
    expect(
      customers.resolve(tenantA, {
        ...sender,
        connectionId: 'connection-b',
        verifiedPhoneE164: otherPhone,
      }),
    ).toBe('other-crm-a');
    expect(customers.events).toEqual(['verified_phone_conflict']);
  });
  it('adds free verified evidence to the same phone-less customer and preserves it on later conflict', () => {
    const customers = createDouble();
    const customerId = customers.resolve(tenantA, sender);
    const firstEvidence = { ...sender, verifiedPhoneE164: '+12025550112' };
    expect(customers.resolve(tenantA, firstEvidence)).toBe(customerId);
    expect(
      customers.resolve(tenantA, {
        ...firstEvidence,
        connectionId: 'connection-b',
      }),
    ).toBe(customerId);

    const conflicting = { ...sender, verifiedPhoneE164: '+12025550113' };
    expect(customers.resolve(tenantA, conflicting)).toBe(customerId);
    expect(customers.events).toEqual(['verified_phone_conflict']);
  });
});
