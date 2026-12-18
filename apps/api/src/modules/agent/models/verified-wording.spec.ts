import { describe, expect, it } from 'vitest';
import {
  checkWording,
  mentionedTimes,
  type WordingFacts,
} from './verified-wording.js';

const hold: WordingFacts = {
  today: '2026-12-18',
  times: ['10:00', '03:32'],
  requiredTimes: ['10:00'],
  dates: ['2026-12-19'],
  requiredDates: ['2026-12-19'],
  knownNames: ['Nahuel', 'Gonzalo'],
  names: ['Nahuel'],
  requiredNames: ['Nahuel'],
  amounts: ['0.00'],
  requiredAmount: '0.00',
  requiredMinutes: [[45], [120]],
  question: true,
};

describe('verified wording', () => {
  it('reads colloquial times, including the afternoon', () => {
    expect(mentionedTimes('mañana a las 10. o a las 9:45')).toEqual([
      ['10:00', '22:00'],
      ['09:45', '21:45'],
    ]);
    expect(mentionedTimes('a las 5 de la tarde')).toEqual([['17:00']]);
    expect(mentionedTimes('los sábados de 9 a 13')).toEqual([
      ['09:00', '21:00'],
      ['13:00'],
    ]);
  });

  it('accepts natural wording of a verified hold', () => {
    expect(
      checkWording(
        'Perfecto, mañana a las 10 con Nahuel. La reunión dura 45 minutos y es sin costo; podés cancelar o reprogramar hasta 2 horas antes. Te lo guardamos hasta las 03:32. ¿Lo confirmamos?',
        hold,
      ),
    ).toBeNull();
  });

  it.each([
    [
      'a different time',
      'Mañana a las 11 con Nahuel, 45 minutos, sin costo, hasta 120 minutos antes. ¿Lo confirmamos?',
      'invented_time',
    ],
    [
      'another professional',
      'Mañana a las 10 con Gonzalo, 45 minutos, sin costo, hasta 120 minutos antes. ¿Lo confirmamos?',
      'invented_name',
    ],
    [
      'the wrong day',
      'El domingo a las 10 con Nahuel, 45 minutos, sin costo, hasta 120 minutos antes. ¿Lo confirmamos?',
      'invented_date',
    ],
    [
      'no policy',
      'Mañana a las 10 con Nahuel, dura 45 minutos y es sin costo. ¿Lo confirmamos?',
      'missing_duration',
    ],
    [
      'no question',
      'Mañana a las 10 con Nahuel, 45 minutos, sin costo, hasta 120 minutos antes.',
      'missing_question',
    ],
    [
      'a false result',
      'Listo, quedó confirmado mañana a las 10 con Nahuel, 45 minutos, sin costo, hasta 120 minutos antes. ¿Algo más?',
      'false_result',
    ],
  ])('rejects %s', (_, text, reason) => {
    expect(checkWording(text, hold)).toBe(reason);
  });

  it('does not take the morning for tomorrow', () => {
    const facts: WordingFacts = {
      today: '2026-12-18',
      times: ['09:00', '13:00', '17:00'],
      dates: ['2026-12-19'],
      knownNames: [],
      names: [],
      amounts: [],
    };
    expect(
      checkWording(
        'Mañana atendemos de 9 a 13, así que a las 17 no tenemos lugar. ¿Te sirve algo por la mañana?',
        facts,
      ),
    ).toBeNull();
    expect(
      checkWording('Hoy a las 9 tenemos lugar.', {
        ...facts,
        dates: ['2026-12-19'],
      }),
    ).toBe('invented_date');
  });

  it('allows reporting only the result that happened', () => {
    const done: WordingFacts = {
      today: '2026-12-18',
      times: ['10:00'],
      dates: ['2026-12-19'],
      knownNames: ['Nahuel'],
      names: ['Nahuel'],
      amounts: [],
      results: ['confirm'],
    };
    expect(
      checkWording(
        '¡Listo! Tu turno quedó confirmado para mañana a las 10 con Nahuel. ¡Te esperamos!',
        done,
      ),
    ).toBeNull();
    expect(checkWording('Listo, quedó cancelado.', done)).toBe('false_result');
  });
});
