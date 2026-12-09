import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  revokeOtherSessionsRequestSchema,
  SESSION_FORBIDDEN_REASONS,
  SESSION_UNAUTHORIZED_REASONS,
  sessionViewSchema,
  signInRequestSchema,
  type SessionView,
} from '@agendoxa/shared';
import type { Request, Response } from 'express';
import { RequestValidationException } from '../../../../../platform/http/request-validation.js';
import { SessionProblemException } from '../../../../../platform/http/session-problem.js';
import {
  SESSION_VIEW_READER,
  type SessionViewReader,
} from '../../../application/ports.js';
import { SessionLifecycle } from '../../../application/session-lifecycle.js';
import { parseSessionBody, SessionHttp } from './session-http.js';

const sessionRequired = () =>
  new SessionProblemException({
    status: 401,
    reason: SESSION_UNAUTHORIZED_REASONS.sessionRequired,
  });
const unavailable = () => new SessionProblemException({ status: 503 });
const throttled = (retryAfterSeconds: number) =>
  new SessionProblemException({ status: 429, retryAfterSeconds });
const passwordRefused = () =>
  new RequestValidationException([
    { path: '/password', message: 'The password cannot be used' },
  ]);

/**
 * The session operations of CON-02 §7.1. A cookie is written only after the
 * store committed and the response is complete.
 */
@Controller('session')
export class SessionController {
  constructor(
    @Inject(SessionLifecycle) private readonly sessions: SessionLifecycle,
    @Inject(SESSION_VIEW_READER) private readonly views: SessionViewReader,
    @Inject(SessionHttp) private readonly http: SessionHttp,
  ) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async signIn(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionView> {
    // Refused before any password work.
    this.http.assertOrigin(request);
    const { email, password } = parseSessionBody(signInRequestSchema, request);
    const result = await this.sessions.signIn(email, password);
    switch (result.kind) {
      case 'authenticated':
        break;
      // `rejected`: the account or credential changed before the commit.
      case 'rejected':
      case 'invalid_credentials':
        throw new SessionProblemException({
          status: 401,
          reason: SESSION_UNAUTHORIZED_REASONS.invalidCredentials,
        });
      case 'validation':
        throw passwordRefused();
      case 'throttled':
        throw throttled(result.retryAfterSeconds);
      case 'unavailable':
        throw unavailable();
    }
    // The session is committed. Without a view the outcome is uncertain: no
    // cookie, and the client reads `GET /session` (API-DM-06).
    const view = await this.views.findActive(result.userId);
    const maxAge = this.http.maxAgeUntil(result.expiresAt);
    if (!view || maxAge < 1) throw unavailable();
    const body = sessionViewSchema.parse({
      ...view,
      csrfToken: result.csrfToken,
    });
    response.setHeader('Set-Cookie', this.http.cookie(result.token, maxAge));
    return body;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async current(@Req() request: Request): Promise<SessionView> {
    const session = await this.authenticate(request);
    const view = await this.views.findActive(session.userId);
    if (!view || this.http.isExpired(session.expiresAt))
      throw sessionRequired();
    return sessionViewSchema.parse({ ...view, csrfToken: session.csrfToken });
  }

  @Delete()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async signOut(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    this.http.assertOrigin(request);
    const session = await this.authenticate(request);
    this.http.assertCsrf(request, session.csrfToken);
    const result = await this.sessions.signOut(session.token);
    if (result.kind === 'invalid') throw sessionRequired();
    if (result.kind === 'unavailable') throw unavailable();
    response.setHeader('Set-Cookie', this.http.cookie('', 0));
  }

  /** Ends the user's other sessions. No cookie is written on any outcome. */
  @Post('revoke-others')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async revokeOthers(@Req() request: Request): Promise<void> {
    this.http.assertOrigin(request);
    const session = await this.authenticate(request);
    this.http.assertCsrf(request, session.csrfToken);
    const { password } = parseSessionBody(
      revokeOtherSessionsRequestSchema,
      request,
    );
    const result = await this.sessions.closeOthers(
      { userId: session.userId, sessionToken: session.token },
      password,
    );
    switch (result.kind) {
      case 'closed':
        return;
      case 'validation':
        throw passwordRefused();
      case 'throttled':
        throw throttled(result.retryAfterSeconds);
      case 'unavailable':
        throw unavailable();
      case 'invalid_credentials':
        // A reset or deactivation can land before the password is read. Only
        // the session is read again; the password is not verified twice.
        await this.authenticate(request);
        break;
      case 'rejected':
        if (result.cause === 'initiator_invalid') throw sessionRequired();
    }
    throw new SessionProblemException({
      status: 403,
      reason: SESSION_FORBIDDEN_REASONS.reauthenticationFailed,
    });
  }

  private async authenticate(request: Request) {
    const token = this.http.readToken(request);
    if (token === null) throw sessionRequired();
    const resolved = await this.sessions.resolve(token);
    if (resolved.kind === 'invalid') throw sessionRequired();
    if (resolved.kind === 'unavailable') throw unavailable();
    return { token, ...resolved };
  }
}
