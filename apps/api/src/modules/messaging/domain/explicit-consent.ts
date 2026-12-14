// Deterministic reading of a customer reply (Spanish, rioplatense) to a pending
// confirmation. The text is untrusted data and nothing here interprets it: a
// reply counts only when every word of it belongs to a closed vocabulary.
// Anything else is `unclear`.

import type { ConfirmationCommand } from '../contracts/confirmation-reply.js';

export type ExplicitConsent = 'affirmative' | 'negative' | 'unclear';

const MAX_LENGTH = 60;

/** Acceptances on their own. */
const ACCEPT = [
  'si',
  'sisi',
  'sip',
  'sipi',
  'sep',
  'dale',
  'de una',
  'va',
  'confirmame',
  'confirmamelo',
  'ok',
  'oka',
  'okey',
  'okay',
  'de acuerdo',
  'perfecto',
  'listo',
  'claro',
  'obvio',
  'acepto',
  'adelante',
  'confirmo',
  'confirmado',
  'confirmalo',
  'confirmala',
  'confirma',
  'hacelo',
  'esta bien',
  '👍',
  '✅',
  '👌',
];

/** Acceptances that name the action, valid only for that command. */
const ACCEPT_ACTION: Record<ConfirmationCommand, readonly string[]> = {
  confirmHoldWithoutDeposit: ['reservalo', 'reservala'],
  cancelOwnBooking: ['cancelalo', 'cancelala', 'cancela', 'anulalo', 'anulala'],
  rescheduleOwnBooking: [
    'movelo',
    'movela',
    'cambialo',
    'cambiala',
    'reprogramalo',
    'reprogramala',
  ],
};

/** Politeness that neither accepts nor refuses. */
const FILLER = [
  'y',
  'gracias',
  'muchas gracias',
  'por favor',
  'porfa',
  'porfavor',
  'bueno',
  'genial',
  'buenisimo',
  'joya',
  'che',
  '🙏',
  '🙂',
  '😊',
  '😀',
  '😄',
];

const REFUSE = [
  'no',
  'nop',
  'nope',
  'no no',
  'nono',
  'mejor no',
  'para nada',
  'no quiero',
  'no confirmo',
  'no acepto',
  'no lo confirmes',
  'no confirmes',
  'no lo canceles',
  'no canceles',
  'no lo muevas',
  'no lo cambies',
  'dejalo',
  'dejala',
  'dejalo asi',
  'dejalo como esta',
  'olvidalo',
  '👎',
  '❌',
];

/** True when the words split entirely into the given phrases. */
function composedOf(
  words: readonly string[],
  phrases: ReadonlySet<string>,
): boolean {
  const reachable = [true];
  for (let end = 1; end <= words.length; end += 1) {
    reachable[end] = reachable.some(
      (ok, start) => ok && phrases.has(words.slice(start, end).join(' ')),
    );
  }
  return reachable[words.length] === true;
}

function normalize(text: string): string[] {
  return (
    text
      .normalize('NFD')
      // Accents, emoji presentation selectors and skin tones.
      .replace(/[̀-ͯ️‍]|[\u{1f3fb}-\u{1f3ff}]/gu, '')
      .toLowerCase()
      // Emoji are words of their own, even when glued to text.
      .replace(/\p{Extended_Pictographic}/gu, ' $& ')
      .replace(/[.,;:!¡'"()*_~-]/g, ' ')
      // "siii", "dalee".
      .replace(/([a-z])\1{2,}/g, '$1')
      .replace(/(dal)e{2,}\b/g, '$1e')
      .split(/\s+/)
      .filter(Boolean)
  );
}

/**
 * `command` narrows verbs that name an action: "cancelalo" accepts a
 * cancellation and nothing else. Without it any action verb counts.
 */
export function classifyExplicitConsent(
  text: string,
  command?: ConfirmationCommand,
): ExplicitConsent {
  if (text.length > MAX_LENGTH || /[?¿]/.test(text)) return 'unclear';
  const words = normalize(text);
  if (words.length === 0) return 'unclear';

  const accepting = new Set([
    ...ACCEPT,
    ...(command ? ACCEPT_ACTION[command] : Object.values(ACCEPT_ACTION).flat()),
  ]);
  const fillers = new Set(FILLER);

  if (
    composedOf(words, new Set([...accepting, ...fillers])) &&
    !composedOf(words, fillers)
  ) {
    return 'affirmative';
  }
  if (
    composedOf(words, new Set([...REFUSE, ...fillers])) &&
    !composedOf(words, fillers)
  ) {
    return 'negative';
  }
  return 'unclear';
}
