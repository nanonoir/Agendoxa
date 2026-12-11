import { describe, expect, it } from 'vitest';
import {
  assertAuditAction,
  AuditRejectedError,
  verifiedOperator,
} from './audit-event.js';

describe('audit event contract', () => {
  it('builds an operator only from a stable opaque identifier', () => {
    expect(verifiedOperator('ops-primary_01').operatorId).toBe(
      'ops-primary_01',
    );
    for (const bad of [
      '',
      'short',
      'ops primary',
      'ops@example.test',
      'x'.repeat(65),
    ]) {
      expect(() => verifiedOperator(bad)).toThrow(AuditRejectedError);
    }
  });

  it('accepts only domain.verb actions', () => {
    expect(() => assertAuditAction('membership.role_changed')).not.toThrow();
    for (const bad of ['', 'membership', 'Membership.role', 'a.b c', 'x.y\n']) {
      expect(() => assertAuditAction(bad)).toThrow(AuditRejectedError);
    }
  });

  it('does not repeat rejected values in the error', () => {
    const input = 'ada@example.test';
    expect(() => assertAuditAction(input)).toThrow(
      new AuditRejectedError('action'),
    );
    expect(() => verifiedOperator(input)).toThrow(
      new AuditRejectedError('operator'),
    );
  });
});
