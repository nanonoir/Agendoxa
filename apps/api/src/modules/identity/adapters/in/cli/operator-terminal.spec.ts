import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  NoTerminalError,
  RawTerminal,
  type TtyInput,
  type TtyOutput,
} from './operator-terminal.js';

function tty(
  over: { input?: Partial<TtyInput>; output?: Partial<TtyOutput> } = {},
) {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: vi.fn(),
  }) as unknown as PassThrough &
    TtyInput & { setRawMode: ReturnType<typeof vi.fn> };
  const output = Object.assign(new PassThrough(), { isTTY: true }) as TtyOutput;
  Object.assign(input, over.input);
  Object.assign(output, over.output);
  let written = '';
  output.on('data', (chunk: Buffer) => (written += chunk.toString()));
  return { input, output, written: () => written };
}
const type = (input: PassThrough, text: string | Buffer) =>
  new Promise<void>((resolve) =>
    setImmediate(() => (input.write(text), resolve())),
  );
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('RawTerminal', () => {
  it('fails closed without a terminal or raw mode', () => {
    for (const over of [
      { input: { isTTY: false } },
      { input: { isTTY: undefined } },
      { input: { setRawMode: undefined } },
      { output: { isTTY: false } },
    ]) {
      const { input, output } = tty(over);
      expect(() => new RawTerminal(input, output)).toThrow(NoTerminalError);
    }
  });

  it('reads a secret without echoing it and restores the terminal', async () => {
    const { input, output, written } = tty();
    const terminal = new RawTerminal(input, output);
    const pending = terminal.secret('Password: ');
    await type(input, 'hunter2\u007fX\r');
    await expect(pending).resolves.toBe('hunterX');
    expect(written()).toContain('Password: ');
    expect(written()).not.toMatch(/hunter|X|\*|[\b]/);
    expect(input.setRawMode.mock.calls).toEqual([[true], [false]]);
    expect(input.listenerCount('data')).toBe(0);
  });

  it('echoes a visible line, edits it and drops escape sequences', async () => {
    const { input, output, written } = tty();
    const terminal = new RawTerminal(input, output);
    const pending = terminal.ask('> ');
    await type(input, 'abc\u007f\u001b[Ad\r');
    await expect(pending).resolves.toBe('abd');
    expect(written()).toContain('abc\b \bd');
  });

  it('preserves split UTF-8 in both hidden password entries', async () => {
    const { input, output, written } = tty();
    const terminal = new RawTerminal(input, output);
    const bytes = Buffer.from('café🔐\r');
    for (const prompt of ['Password: ', 'Confirm password: ']) {
      const pending = terminal.secret(prompt);
      await type(input, bytes.subarray(0, 4));
      await type(input, bytes.subarray(4, 7));
      await type(input, bytes.subarray(7));
      await expect(pending).resolves.toBe('café🔐');
    }
    expect(written()).toBe('Password: \nConfirm password: \n');
  });

  it('cancels on Ctrl-C and Ctrl-D without keeping what was typed', async () => {
    for (const key of ['\u0003', '\u0004']) {
      const { input, output } = tty();
      const terminal = new RawTerminal(input, output);
      const pending = terminal.secret('Password: ');
      await type(input, `secret${key}`);
      await expect(pending).resolves.toBeNull();
      expect(input.setRawMode).toHaveBeenLastCalledWith(false);
    }
  });

  it('ends the read when the stream ends or fails', async () => {
    for (const end of [
      (i: PassThrough) => i.end(),
      (i: PassThrough) => i.destroy(new Error('x')),
    ]) {
      const { input, output } = tty();
      const terminal = new RawTerminal(input, output);
      const pending = terminal.secret('Password: ');
      await settle();
      end(input);
      await expect(pending).resolves.toBeNull();
      expect(input.setRawMode).toHaveBeenLastCalledWith(false);
    }
  });

  it('cancels a pending read when stopped and refuses later ones', async () => {
    const { input, output } = tty();
    const terminal = new RawTerminal(input, output);
    const pending = terminal.ask('> ');
    await settle();
    terminal.stop();
    await expect(pending).resolves.toBeNull();
    await expect(terminal.secret('Password: ')).resolves.toBeNull();
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
  });

  it('restores the terminal even if raw mode cannot be entered', async () => {
    const { input, output } = tty();
    input.setRawMode.mockImplementationOnce(() => {
      throw new Error('gone');
    });
    const terminal = new RawTerminal(input, output);
    await expect(terminal.secret('Password: ')).resolves.toBeNull();
    expect(input.listenerCount('data')).toBe(0);
  });
});
