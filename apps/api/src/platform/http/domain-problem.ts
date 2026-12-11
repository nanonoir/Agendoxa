import type { LateChangeNotice } from '@agendoxa/shared';
import { HttpException } from '@nestjs/common';

const REASON_PATTERN = /^[a-z][a-z0-9_]*$/;

export type DomainProblemStatus = 400 | 401 | 403 | 404 | 409 | 413 | 422 | 503;

/**
 * Structured HTTP exception carrying a safe, stable CON-02 `reason` code
 * (API-DM-09) without leaking exception messages, SQL, or secrets.
 */
export class DomainProblemException extends HttpException {
  readonly reason?: string;

  constructor(
    status: DomainProblemStatus,
    reason?: string,
    readonly lateChange?: LateChangeNotice,
  ) {
    super('Domain request refused', status);
    if (reason !== undefined) {
      if (!REASON_PATTERN.test(reason)) {
        throw new Error(`Invalid CON-02 problem reason: ${reason}`);
      }
      this.reason = reason;
    }
  }
}
