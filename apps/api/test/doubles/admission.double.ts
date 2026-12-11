import type {
  AdmissionPort,
  ConversationAdmission,
  ConversationAdmissionLookup,
  ConversationAdmissionObservation,
  ConversationAdmissionRequest,
} from '../../src/workflows/contracts/admission-port.js';

export function admissionDouble(
  outcome: Exclude<ConversationAdmission, { kind: 'already_admitted' }>,
): AdmissionPort {
  const admissions = new Map<
    string,
    { request: ConversationAdmissionRequest; admissionId: string }
  >();
  const keyOf = ({ tenantId, operationId }: ConversationAdmissionLookup) =>
    JSON.stringify([tenantId, operationId]);

  function find(
    input: ConversationAdmissionLookup,
  ): ConversationAdmissionObservation {
    const existing = admissions.get(keyOf(input));
    if (!existing) return { kind: 'none' };

    const { request } = existing;
    if (
      input.connectionId !== request.connectionId ||
      input.conversationId !== request.conversationId ||
      input.requesterCustomerId !== request.requesterCustomerId ||
      input.command !== request.command ||
      (input.inputFingerprint !== undefined &&
        input.inputFingerprint !== request.inputFingerprint)
    ) {
      return { kind: 'operation_id_conflict' };
    }
    return { kind: 'found', admissionId: existing.admissionId };
  }

  return {
    findAdmissionInScope: (_scope, input) => Promise.resolve(find(input)),
    admitInScope: (_scope, input) => {
      const existing = find(input);
      if (existing.kind === 'found') {
        return Promise.resolve({
          kind: 'already_admitted',
          admissionId: existing.admissionId,
        });
      }
      if (existing.kind === 'operation_id_conflict') {
        return Promise.resolve({
          kind: 'refused',
          reason: 'operation_id_conflict',
        });
      }
      if (outcome.kind === 'admitted') {
        admissions.set(keyOf(input), {
          request: { ...input },
          admissionId: outcome.admissionId,
        });
      }
      return Promise.resolve(outcome);
    },
  };
}
