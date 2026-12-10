// Deterministic test double for optional `MessagingPresencePort` (MSG-03 #112, ND-2A).
// Test code only: excluded from `apps/api` production build (`tsconfig.build.json`).

import type {
  MarkReadCommand,
  MessagingPresenceCapabilities,
  MessagingPresencePort,
  PresenceSignalResult,
  TypingSignalCommand,
} from '../../src/modules/messaging/application/ports/index.js';

export type RecordedPresenceOperation =
  | {
      readonly operation: 'markRead';
      readonly command: MarkReadCommand;
      readonly result: PresenceSignalResult;
    }
  | {
      readonly operation: 'startTyping';
      readonly command: TypingSignalCommand;
      readonly result: PresenceSignalResult;
    }
  | {
      readonly operation: 'stopTyping';
      readonly command: TypingSignalCommand;
      readonly result: PresenceSignalResult;
    };

export interface FakeMessagingPresenceOptions {
  readonly provider?: string;
  readonly readReceipts?: boolean;
  readonly typingIndicators?: boolean;
}

export class FakeMessagingPresenceDouble implements MessagingPresencePort {
  readonly capabilities: MessagingPresenceCapabilities;
  readonly recordedOperations: RecordedPresenceOperation[] = [];

  private readonly queuedMarkReadResults: PresenceSignalResult[] = [];
  private readonly queuedStartTypingResults: PresenceSignalResult[] = [];
  private readonly queuedStopTypingResults: PresenceSignalResult[] = [];

  constructor(options: FakeMessagingPresenceOptions = {}) {
    this.capabilities = Object.freeze({
      provider: options.provider ?? 'fake-presence-double',
      readReceipts: options.readReceipts ?? true,
      typingIndicators: options.typingIndicators ?? true,
    });
  }

  scriptMarkReadResults(...results: PresenceSignalResult[]): void {
    this.queuedMarkReadResults.push(...results);
  }

  scriptStartTypingResults(...results: PresenceSignalResult[]): void {
    this.queuedStartTypingResults.push(...results);
  }

  scriptStopTypingResults(...results: PresenceSignalResult[]): void {
    this.queuedStopTypingResults.push(...results);
  }

  markRead(command: MarkReadCommand): Promise<PresenceSignalResult> {
    const result: PresenceSignalResult = !this.capabilities.readReceipts
      ? { kind: 'unsupported', reason: 'capability_unavailable' }
      : (this.queuedMarkReadResults.shift() ?? { kind: 'applied' });

    this.recordedOperations.push({ operation: 'markRead', command, result });
    return Promise.resolve(result);
  }

  startTyping(command: TypingSignalCommand): Promise<PresenceSignalResult> {
    const result: PresenceSignalResult = !this.capabilities.typingIndicators
      ? { kind: 'unsupported', reason: 'capability_unavailable' }
      : (this.queuedStartTypingResults.shift() ?? { kind: 'applied' });

    this.recordedOperations.push({ operation: 'startTyping', command, result });
    return Promise.resolve(result);
  }

  stopTyping(command: TypingSignalCommand): Promise<PresenceSignalResult> {
    const result: PresenceSignalResult = !this.capabilities.typingIndicators
      ? { kind: 'unsupported', reason: 'capability_unavailable' }
      : (this.queuedStopTypingResults.shift() ?? { kind: 'applied' });

    this.recordedOperations.push({ operation: 'stopTyping', command, result });
    return Promise.resolve(result);
  }
}
