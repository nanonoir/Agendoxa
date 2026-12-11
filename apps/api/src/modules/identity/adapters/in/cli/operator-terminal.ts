import type { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

/** `null` means the operator cancelled or the terminal went away. */
export interface TerminalPort {
  say(text: string): void;
  ask(prompt: string): Promise<string | null>;
  /** No echo, no history. */
  secret(prompt: string): Promise<string | null>;
}

export interface TtyInput extends Readable {
  isTTY?: boolean;
  setRawMode?: (enabled: boolean) => unknown;
}

export interface TtyOutput extends Writable {
  isTTY?: boolean;
}

/** Hidden entry is impossible here: the console must not start. */
export class NoTerminalError extends Error {
  constructor() {
    super('A local interactive terminal is required');
    this.name = 'NoTerminalError';
  }
}

const MAX_LINE = 1_024;

/**
 * Reads keystrokes in raw mode, so a secret is never echoed and never reaches
 * a shell history. Fails closed unless both streams are real terminals with
 * raw mode. Raw mode is restored after every read, on cancel and on error.
 */
export class RawTerminal implements TerminalPort {
  private cancelRead: (() => void) | null = null;
  private stopped = false;

  constructor(
    private readonly input: TtyInput,
    private readonly output: TtyOutput,
  ) {
    if (
      input.isTTY !== true ||
      output.isTTY !== true ||
      typeof input.setRawMode !== 'function'
    ) {
      throw new NoTerminalError();
    }
  }

  say(text: string): void {
    this.output.write(`${text}\n`);
  }

  ask(prompt: string): Promise<string | null> {
    return this.read(prompt, true);
  }

  secret(prompt: string): Promise<string | null> {
    return this.read(prompt, false);
  }

  /** Ends any pending read as cancelled; later reads are cancelled at once. */
  stop(): void {
    this.stopped = true;
    this.cancelRead?.();
  }

  /** Synchronous, for signal and exit handlers. */
  restore(): void {
    try {
      this.input.setRawMode?.(false);
    } catch {
      // Nothing else to do on a terminal that is already gone.
    }
  }

  private read(prompt: string, echo: boolean): Promise<string | null> {
    if (this.stopped) return Promise.resolve(null);
    this.output.write(prompt);
    return new Promise<string | null>((resolve) => {
      const chars: string[] = [];
      const finish = (value: string | null) => {
        this.input.off('data', onData);
        this.input.off('end', onEnd);
        this.input.off('error', onEnd);
        this.cancelRead = null;
        this.restore();
        this.input.pause();
        this.output.write('\n');
        resolve(value);
      };
      const onEnd = () => finish(null);
      // 0: text; 1: after ESC; 2: inside a CSI/SS3 sequence up to its final byte.
      let escape = 0;
      const decoder = new StringDecoder('utf8');
      const onData = (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
        for (const char of text) {
          if (escape === 1) {
            escape = char === '[' || char === 'O' ? 2 : 0;
            continue;
          }
          if (escape === 2) {
            if (char >= '@' && char <= '~') escape = 0;
            continue;
          }
          if (char === '\u001b') {
            escape = 1;
            continue;
          }
          if (char === '\r' || char === '\n') return finish(chars.join(''));
          // Ctrl-C and Ctrl-D: cancel without keeping what was typed.
          if (char === '\u0003' || char === '\u0004') return finish(null);
          if (char === '\u007f' || char === '\b') {
            if (chars.pop() !== undefined && echo) this.output.write('\b \b');
          } else if (char >= ' ' && chars.length < MAX_LINE) {
            chars.push(char);
            if (echo) this.output.write(char);
          }
        }
      };
      this.cancelRead = () => finish(null);
      try {
        this.input.setRawMode?.(true);
        this.input.on('data', onData);
        this.input.on('end', onEnd);
        this.input.on('error', onEnd);
        this.input.resume();
      } catch {
        finish(null);
      }
    });
  }
}
