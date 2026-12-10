// Typed domain errors for the messaging module (MSG-04..MSG-07).
// Plain TypeScript only: zero NestJS, HTTP, or Drizzle imports.

export class MessagingDomainError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 503,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ChannelConnectionNotFoundError extends MessagingDomainError {
  constructor() {
    super(404, 'connection_not_found', 'Channel connection not found');
  }
}

export class ChannelNumberInUseError extends MessagingDomainError {
  constructor() {
    super(
      409,
      'number_in_use',
      'Phone number is already assigned to an active or paused connection',
    );
  }
}

export class ChannelInstanceInUseError extends MessagingDomainError {
  constructor() {
    super(
      409,
      'instance_in_use',
      'Provider instance key is already assigned to an active or paused connection',
    );
  }
}

export class ChannelConnectionStateError extends MessagingDomainError {
  constructor(reason = 'connection_state_changed', message?: string) {
    super(
      409,
      reason,
      message ?? 'Channel connection state prevents this operation',
    );
  }
}

export class InvalidConnectionResourcesError extends MessagingDomainError {
  constructor() {
    super(
      422,
      'invalid_resources',
      'One or more resources do not belong to this tenant or are inactive',
    );
  }
}

export class ProviderUnavailableError extends MessagingDomainError {
  constructor(reason = 'provider_unavailable') {
    super(503, reason, 'WhatsApp provider is currently unavailable');
  }
}

export class ConversationNotFoundError extends MessagingDomainError {
  constructor() {
    super(404, 'conversation_not_found', 'Conversation not found');
  }
}

export class InvalidCursorError extends MessagingDomainError {
  constructor() {
    super(400, 'invalid_cursor', 'Pagination cursor is invalid');
  }
}

export class IdempotencyConflictError extends MessagingDomainError {
  constructor(reason = 'idempotency_key_reused') {
    super(409, reason, 'Idempotency key was reused with different parameters');
  }
}
