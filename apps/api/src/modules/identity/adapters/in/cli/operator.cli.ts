// Local interactive operator console (IAM-01, G-5). A standalone entrypoint:
// it opens no port, is not registered in `AppModule` and runs only on a real
// terminal as an account mapped in the instance operator file.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { MembershipCommands } from '../../../index.js';
import { OperatorCommands } from '../../../application/operator-commands.js';
import { OperatorOnboarding } from '../../../application/operator-onboarding.js';
import { OperatorCliModule } from './operator-cli.module.js';
import { runConsole } from './operator-console.js';
import { OperatorDeniedError, resolveOperator } from './operator-account.js';
import { NoTerminalError, RawTerminal } from './operator-terminal.js';

const DEFAULT_OPERATORS_FILE = '/etc/agendoxa/operators.json';

const rootEnv = fileURLToPath(
  new URL('../../../../../../../../.env', import.meta.url),
);
let terminal: RawTerminal | undefined;
const interrupted = () => {
  terminal?.stop();
  terminal?.restore();
};

try {
  // Fail closed first: no terminal or no mapped account means no database.
  terminal = new RawTerminal(process.stdin, process.stdout);
  const operator = resolveOperator(
    process.env.AGENDOXA_OPERATORS_FILE ?? DEFAULT_OPERATORS_FILE,
  );
  try {
    if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  } catch {
    throw new Error('Could not load the configuration');
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, interrupted);
  }
  const app = await NestFactory.createApplicationContext(OperatorCliModule, {
    logger: false,
  });
  try {
    await runConsole({
      terminal,
      operator,
      onboarding: app.get(OperatorOnboarding, { strict: false }),
      memberships: app.get(MembershipCommands, { strict: false }),
      commands: app.get(OperatorCommands, { strict: false }),
    });
  } finally {
    terminal.restore();
    await app.close();
  }
} catch (error) {
  terminal?.restore();
  // Only fixed texts: connection strings, paths and accounts stay unprinted.
  console.error(
    error instanceof NoTerminalError
      ? 'A local interactive terminal is required.'
      : error instanceof OperatorDeniedError
        ? `Operator access denied (${error.denial}).`
        : 'The operator console could not start or stop cleanly.',
  );
  process.exitCode = 1;
}
