import { HttpException } from '@nestjs/common';
import type {
  SESSION_FORBIDDEN_REASONS,
  SESSION_UNAUTHORIZED_REASONS,
} from '@agendoxa/shared';

type ValueOf<T> = T[keyof T];

/** The session outcomes of CON-02; only these reasons can be sent. */
export type SessionProblem =
  | { status: 401; reason: ValueOf<typeof SESSION_UNAUTHORIZED_REASONS> }
  | { status: 403; reason: ValueOf<typeof SESSION_FORBIDDEN_REASONS> }
  | { status: 429; retryAfterSeconds: number }
  | { status: 503 };

export class SessionProblemException extends HttpException {
  constructor(readonly problem: SessionProblem) {
    super('Session request refused', problem.status);
  }
}
