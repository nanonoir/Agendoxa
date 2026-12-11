import type {
  AdmissionPort,
  ConversationAdmission,
} from '../../src/workflows/contracts/admission-port.js';

export function admissionDouble(outcome: ConversationAdmission): AdmissionPort {
  return {
    admitInScope: () => Promise.resolve(outcome),
  };
}
