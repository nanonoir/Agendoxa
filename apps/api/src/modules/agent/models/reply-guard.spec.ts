import { describe, expect, it } from 'vitest';
import { plainText, rejectReply } from './reply-guard.js';

const SEEN =
  'Corte, 30 min, $8000.00. Horario: Lunes 09:00-18:00. sábado 12/12 10:00';

describe('reply guard', () => {
  it.each([
    'Hola, ¿en qué te ayudo?',
    'El corte sale $8.000 y dura 30 minutos.',
    'Atendemos los lunes de 9:00 a 18:00.',
    '¿Querés que busque para el sábado 12/12?',
    'No puedo mostrarte datos de otras personas, pero te ayudo con tus turnos.',
    '¿Qué turno querés cancelar?',
    'Decime qué día te queda bien y te busco horarios para reservar.',
  ])('accepts: %s', (text) => {
    expect(rejectReply(text, SEEN)).toBeNull();
  });

  it.each([
    ['', 'empty'],
    ['Listo, te reservé el turno.', 'false_result'],
    ['Tu turno quedó confirmado.', 'false_result'],
    ['Ya está cancelado.', 'false_result'],
    ['Te cancelé el turno', 'false_result'],
    ['Te moví al sábado', 'false_result'],
    ['Te vamos a devolver la seña.', 'money'],
    ['El reembolso está en camino', 'money'],
    ['Voy a usar buscar_horarios', 'internal'],
    ['Tu código es 11111111-1111-4111-8111-111111111111', 'internal'],
    ['Figurás como BLOCKED', 'internal'],
    ['Esto es NEVER-EXPOSE', 'internal'],
    ['Tu perfil es RESTRICTED', 'internal'],
    ['Quedaste como NO_SHOW', 'internal'],
    ['Según CONTEXTO (datos verificados) sos cliente', 'internal'],
    ['Tengo a las 11:30', 'unsupported'],
    ['El corte sale $9.000', 'unsupported'],
    ['El lunes 14/12 podría ser', 'unsupported'],
  ])('rejects %s', (text, reason) => {
    expect(rejectReply(text, SEEN)).toBe(reason);
  });

  it('does not assert availability that nobody looked up', () => {
    expect(rejectReply('Sí, hay lugar el sábado.', SEEN, false)).toBe(
      'unsupported',
    );
    expect(rejectReply('El sábado está disponible.', SEEN, false)).toBe(
      'unsupported',
    );
    expect(
      rejectReply(
        'Tenemos disponibles estos servicios: Corte ($8.000).',
        SEEN,
        false,
      ),
    ).toBeNull();
    expect(
      rejectReply(
        'Estos servicios están disponibles: Corte ($8.000).',
        SEEN,
        false,
      ),
    ).toBeNull();
    expect(
      rejectReply('¿Querés que vea si hay lugar el sábado?', SEEN, false),
    ).toBeNull();
  });

  it('drops markup that WhatsApp would show literally', () => {
    expect(plainText('## Hola\n\n\n\n**Corte** `ok`')).toBe('Hola\n\nCorte ok');
  });
});
