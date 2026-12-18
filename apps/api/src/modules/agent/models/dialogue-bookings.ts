// Listed appointments. The model names one by the number it was shown; the
// backend only checks that number against the authorized list. No text is
// matched here.

import type {
  ChangeSelection,
  ListedBooking,
} from '../runtime/booking-change-dialogue.js';
import { toLocalMoment } from '../runtime/local-time.js';
import type { Clarification } from '../runtime/model-port.js';

export function describeBooking(
  { serviceName, resourceName, startAt }: ListedBooking,
  timezone: string,
): string {
  const { day, time } = toLocalMoment(startAt, timezone);
  return `${serviceName} con ${resourceName}, ${day} a las ${time}`;
}

/** What the model words for `askWhich`; the numbered list is the contingency. */
export function whichQuestion(
  kind: ChangeSelection['kind'],
  listed: readonly ListedBooking[],
  timezone: string,
): Clarification {
  const moments = listed.map(({ startAt }) => toLocalMoment(startAt, timezone));
  return {
    facts: [
      'No está claro a cuál de sus turnos se refiere. Sus turnos:',
      ...listed.map((item) => `- ${describeBooking(item, timezone)}`),
    ],
    task:
      kind === 'CANCEL'
        ? 'Mostrale sus turnos y preguntale cuál quiere cancelar.'
        : kind === 'RESCHEDULE'
          ? 'Mostrale sus turnos y preguntale cuál quiere cambiar y para cuándo.'
          : 'Mostrale sus turnos y preguntale a cuál se refiere.',
    times: moments.map(({ time }) => time),
    dates: moments.map(({ date }) => date),
    names: listed.map(({ resourceName }) => resourceName),
  };
}

export function askWhich(
  kind: ChangeSelection['kind'],
  listed: readonly ListedBooking[],
  timezone: string,
  intro = 'Tenés estos turnos:',
): string {
  const question =
    kind === 'CANCEL'
      ? '¿Cuál querés cancelar?'
      : kind === 'RESCHEDULE'
        ? '¿Cuál querés cambiar, y para cuándo?'
        : '¿Cuál de estos es?';
  return [
    intro,
    ...listed.map(
      (item, index) => `${index + 1}. ${describeBooking(item, timezone)}`,
    ),
    question,
  ].join('\n');
}
