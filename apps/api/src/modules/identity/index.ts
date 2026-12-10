// Nest composition export (MOD-DM-10).
export { IdentityModule, type IdentityConfig } from './identity.module.js';
export {
  ADMIN_AUTHORITY,
  type AdminAuthority,
} from './application/staff-roles.js';
export {
  MembershipCommands,
  type AttachOutcome,
  type DeactivateOutcome,
  type MembershipResult,
  type ReassignOutcome,
} from './application/membership-commands.js';
export {
  OperatorCommands,
  type DisableOutcome,
  type OperatorCommandResult,
} from './application/operator-commands.js';
export {
  OperatorOnboarding,
  type AdminInput,
  type BootstrapOutcome,
  type CreateUserOutcome,
  type OnboardingResult,
} from './application/operator-onboarding.js';
export {
  TENANT_REQUEST_CONTEXT,
  type TenantRequestContext,
} from './adapters/in/http/tenant-request-context.js';
