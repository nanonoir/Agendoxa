import { describe, expect, it } from 'vitest';
import type { TransactionScope } from '../src/platform/transactions/transaction-runner.js';
import type { ConversationAdmissionRequest } from '../src/workflows/contracts/admission-port.js';
import { admissionDouble } from './doubles/admission.double.js';

const scope = {} as TransactionScope;
const request: ConversationAdmissionRequest = {
  tenantId: 'tenant',
  connectionId: 'connection',
  conversationId: 'conversation',
  requesterCustomerId: 'requester',
  command: 'createHold',
  operationId: 'operation',
  inputFingerprint: 'original',
  controlRevision: 'rev-1',
};
const { inputFingerprint: _inputFingerprint, ...recovery } = request;

describe('conversation admission contract double', () => {
  it('queries without creating an admission', async () => {
    const port = admissionDouble({
      kind: 'admitted',
      admissionId: 'admission',
    });
    await expect(port.findAdmissionInScope(scope, recovery)).resolves.toEqual({
      kind: 'none',
    });
    await expect(port.findAdmissionInScope(scope, recovery)).resolves.toEqual({
      kind: 'none',
    });
    await expect(port.admitInScope(scope, request)).resolves.toEqual({
      kind: 'admitted',
      admissionId: 'admission',
    });
    await expect(port.findAdmissionInScope(scope, recovery)).resolves.toEqual({
      kind: 'found',
      admissionId: 'admission',
    });
    await expect(port.admitInScope(scope, request)).resolves.toEqual({
      kind: 'already_admitted',
      admissionId: 'admission',
    });
  });

  it('returns conflict without reusing an existing admission for different inputs', async () => {
    const port = admissionDouble({
      kind: 'admitted',
      admissionId: 'admission',
    });
    await port.admitInScope(scope, request);
    await expect(
      port.findAdmissionInScope(scope, {
        ...recovery,
        inputFingerprint: 'different',
      }),
    ).resolves.toEqual({ kind: 'operation_id_conflict' });
    await expect(
      port.admitInScope(scope, {
        ...request,
        command: 'confirmHoldWithoutDeposit',
      }),
    ).resolves.toEqual({ kind: 'refused', reason: 'operation_id_conflict' });
  });
});
