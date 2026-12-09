import { DependencyUnavailableError } from '../../../../../platform/errors/dependency-unavailable.js';

/**
 * A session read or write that did not complete; a failed COMMIT leaves the
 * outcome unknown. Only the SQLSTATE survives (`55P03` is a lock timeout): the
 * driver error carries SQL and parameters, so it is not kept as `cause`.
 */
export class SessionStoreError extends DependencyUnavailableError {
  override readonly name = 'SessionStoreError';

  constructor(readonly sqlState: string | null) {
    super('Session store operation did not complete');
  }
}

export function storeFailure(error: unknown): SessionStoreError {
  return error instanceof SessionStoreError
    ? error
    : new SessionStoreError(sqlStateOf(error));
}

/**
 * Drizzle wraps the driver error, which stays as its `cause`. Only a server
 * error has a `severity`: Node codes such as `EPIPE` also look like SQLSTATE.
 */
function sqlStateOf(error: unknown): string | null {
  type Driver = { severity?: unknown; code?: unknown; cause?: unknown };
  const surface = error as Driver | null;
  for (const value of [surface, surface?.cause as Driver | undefined]) {
    if (typeof value?.severity !== 'string') continue;
    const { code } = value;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return null;
}

/**
 * Sanitizes a port method and reports its failure here, before the
 * application turns it into `unavailable`.
 */
export function observed<A extends unknown[], R>(
  report: (operation: string, sqlState: string | null) => void,
  operation: string,
  run: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return async (...args) => {
    try {
      return await run(...args);
    } catch (error) {
      const failure = storeFailure(error);
      report(operation, failure.sqlState);
      throw failure;
    }
  };
}
