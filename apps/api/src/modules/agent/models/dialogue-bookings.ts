// Listed appointments. The model names one by the number it was shown; the
// backend only checks that number against the authorized list. No text is
// matched here.

import type {
  ChangeSelection,
  ListedBooking,
} from '../runtime/booking-change-dialogue.js';
import { toLocalMoment } from '../runtime/local-time.js';

export function describeBooking(
  { serviceName, resourceName, startAt }: ListedBooking,
  timezone: string,
): string {
  const { day, time } = toLocalMoment(startAt, timezone);
  return `${serviceName} con ${resourceName}, ${day} a las ${time}`;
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
