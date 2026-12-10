import type { OperatorIdentity } from '../../../../../platform/audit/audit-event.js';
import type { MembershipCommands } from '../../../application/membership-commands.js';
import type { OperatorCommands } from '../../../application/operator-commands.js';
import type { OperatorOnboarding } from '../../../application/operator-onboarding.js';
import type { TerminalPort } from './operator-terminal.js';

export interface ConsoleDeps {
  terminal: TerminalPort;
  /** Already verified from the operating-system account. */
  operator: OperatorIdentity;
  onboarding: OperatorOnboarding;
  memberships: MembershipCommands;
  commands: OperatorCommands;
}

/** The only texts the console prints about an outcome: no error detail. */
const MESSAGES: Record<string, string> = {
  created: 'Created.',
  attached: 'Membership created.',
  reset: 'Password reset; every session was closed. No session was issued.',
  revoked: 'Every session of the user was closed. The password is unchanged.',
  disabled: 'User disabled; every session was closed.',
  email_taken: 'That email already belongs to an account. Nothing changed.',
  slug_taken: 'That business slug is taken. Nothing changed.',
  user_unavailable: 'The user does not exist or is not active.',
  role_unavailable: 'The role does not exist in that business.',
  already_member: 'The user already has a membership there. Nothing changed.',
  tenant_not_found: 'The business does not exist.',
  user_not_found: 'The user does not exist.',
  last_admin:
    'Refused: a business would be left without an active Admin. Nothing changed.',
  membership_changed:
    'Refused: the memberships changed while running. Nothing changed; try again.',
  unavailable:
    'The operation did not complete and nothing was kept. Try again later.',
};
const FIELDS = new Set([
  'email',
  'fullName',
  'password',
  'name',
  'slug',
  'timezone',
  'currency',
  'userId',
  'tenantId',
  'roleId',
  'membershipId',
]);
const IDENTIFIERS = ['tenantId', 'userId', 'membershipId'] as const;

type Outcome = { kind: string; field?: string } & Record<string, unknown>;

function report(terminal: TerminalPort, outcome: Outcome): void {
  if (outcome.kind === 'invalid') {
    const field = FIELDS.has(String(outcome.field)) ? outcome.field : 'input';
    terminal.say(`Invalid ${String(field)}. Nothing changed.`);
    return;
  }
  terminal.say(MESSAGES[outcome.kind] ?? 'Unexpected result. Nothing changed.');
  for (const key of IDENTIFIERS) {
    const value = outcome[key];
    if (typeof value === 'string') terminal.say(`  ${key}: ${value}`);
  }
}

class Cancelled extends Error {}

/**
 * Prompts and a confirmation, then one use-case call. The thin adapter holds no
 * rule: validation, authorization and audit live in the use cases. Passwords
 * come only from hidden entry and are never printed or kept after the call.
 */
export async function runConsole(deps: ConsoleDeps): Promise<void> {
  const { terminal, operator } = deps;
  const text = async (label: string): Promise<string> => {
    const value = await terminal.ask(`${label}: `);
    if (value === null) throw new Cancelled();
    return value.trim();
  };
  const newPassword = async (): Promise<string> => {
    const first = await terminal.secret('New password (hidden): ');
    const again =
      first && (await terminal.secret('Repeat password (hidden): '));
    if (first === null || again === null) throw new Cancelled();
    if (first !== again) {
      terminal.say('The passwords differ. Nothing changed.');
      throw new Cancelled();
    }
    return first;
  };
  const confirm = async (summary: string, phrase: string): Promise<void> => {
    terminal.say(summary);
    const typed = await terminal.ask(`Type ${phrase} to confirm: `);
    if (typed?.trim() !== phrase) {
      terminal.say('Not confirmed. Nothing changed.');
      throw new Cancelled();
    }
  };

  const actions: Record<string, () => Promise<Outcome>> = {
    '1': async () => {
      const email = await text('Account email');
      const fullName = await text('Full name');
      const password = await newPassword();
      await confirm(`Create the account ${email}.`, 'CREATE');
      return deps.onboarding.createUser(operator, {
        email,
        fullName,
        password,
      });
    },
    '2': async () => {
      const business = {
        name: await text('Business name'),
        slug: await text('Slug'),
        timezone: await text('Timezone (IANA)'),
        currency: await text('Currency (ISO 4217)'),
      };
      const userId = await text('Existing admin user ID (empty for a new one)');
      const admin = userId
        ? ({ kind: 'existing', userId } as const)
        : ({
            kind: 'new',
            email: await text('Admin email'),
            fullName: await text('Admin full name'),
            password: await newPassword(),
          } as const);
      await confirm(
        `Create the business ${business.slug} with its first Admin.`,
        'CREATE',
      );
      return deps.onboarding.bootstrapBusiness(operator, { business, admin });
    },
    '3': async () => {
      const input = {
        tenantId: await text('Business ID'),
        userId: await text('User ID'),
        roleId: await text('Role ID'),
      };
      await confirm('Add the user to the business with that role.', 'ATTACH');
      return deps.memberships.attach(operator, input);
    },
    '4': async () => {
      const userId = await text('User ID');
      const password = await newPassword();
      await confirm(
        `Replace the password of ${userId} and close all its sessions.`,
        'RESET',
      );
      return deps.commands.resetCredential(operator, userId, password);
    },
    '5': async () => {
      const userId = await text('User ID');
      await confirm(
        `Close every session of ${userId}; its password stays.`,
        'REVOKE',
      );
      return deps.commands.revokeSessions(operator, userId);
    },
    '6': async () => {
      const userId = await text('User ID');
      await confirm(
        `Disable ${userId} in every business and close all its sessions.`,
        'DISABLE',
      );
      return deps.commands.disableUser(operator, userId);
    },
  };

  terminal.say('Agendoxa instance operator console');
  for (;;) {
    terminal.say(
      '\n1 Create account   2 Create business   3 Add membership\n' +
        '4 Reset password   5 Revoke sessions   6 Disable user   0 Exit',
    );
    const choice = await terminal.ask('> ');
    if (choice === null || choice.trim() === '0') return;
    const key = choice.trim();
    const action = Object.hasOwn(actions, key) ? actions[key] : undefined;
    if (!action) {
      terminal.say('Choose a listed option.');
      continue;
    }
    try {
      report(terminal, await action());
    } catch (error) {
      if (error instanceof Cancelled) {
        terminal.say('Cancelled.');
        // A closed terminal also ends the loop on the next prompt.
        continue;
      }
      terminal.say(MESSAGES.unavailable);
    }
  }
}
