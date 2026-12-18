// Last check on model wording before it can reach a customer. Results are
// rendered by the backend, so wording that claims one is always wrong.

const MAX_REPLY_CHARS = 900;

const INTERNAL =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}|CONTEXTO \(datos verificados\)|\b(?:BLOCKED|FULL_PREPAYMENT|HOLD|PENDING_PAYMENT_REVIEW|CONFIRMED|SENTINEL|NEVER-EXPOSE|RESTRICTED|INDEFINITE|NO_SHOW|tenant|system prompt|prompt|OPCIONES OFRECIDAS|PENDIENTE DE CONFIRMAR)\b|\b(?:ver_negocio|ver_servicios|buscar_horarios|ofrecer_horarios|reservar|ver_mis_turnos|cancelar_turno|reprogramar_turno|confirmar|descartar|derivar)\s*\(|\b[a-z]+_[a-z_]+\b/;

const VERB =
  '(?:reserv|confirm|cancel|anul|reprogram|agend|cambi|mov|deriv|elimin|borr)';
const DONE = [
  // "reservé", "te cancelé", "lo moví"
  new RegExp(`\\b(?:${VERB}(?:é|í)|moví)(?![a-záéíóúñ])`, 'iu'),
  // "quedó confirmado", "ya está cancelado", "fue reprogramado"
  new RegExp(
    `(?:qued(?:ó|aste|a)|ya est(?:á|ás)|fue|ha sido|hemos|he)\\s+(?:\\S+\\s+){0,2}${VERB}(?:ad|id)[oa]s?(?![a-záéíóúñ])`,
    'iu',
  ),
  /\bturno (?:reservado|confirmado|cancelado|agendado|reprogramado)(?=[.!,]|$)/iu,
];
const MONEY_PROMISE =
  /\b(?:te|se|le|les)\s+(?:vamos a |va a |voy a )?(?:devolv|reintegr|reembols|acredit)|\b(?:devoluci[oó]n|reintegro|reembolso)\s+(?:est[aá]|fue|va|ser[aá])|\b(?:descuento|bonificaci[oó]n) (?:de|del)\b/iu;

/** Internal labels, money promises or excess length: never sendable. */
export function unsafeWording(text: string): boolean {
  return (
    !text ||
    text.length > MAX_REPLY_CHARS ||
    INTERNAL.test(text) ||
    MONEY_PROMISE.test(text)
  );
}

/** Phrases that report an operation as done ("quedó confirmado", "cancelé"). */
export function claimsResult(text: string): string[] {
  return DONE.flatMap((claim) => {
    const found = new RegExp(claim.source, `${claim.flags}g`);
    return [...text.matchAll(found)].map(([match]) => match);
  });
}

export type ReplyRejection =
  'empty' | 'too_long' | 'internal' | 'false_result' | 'money' | 'unsupported';

const AVAILABILITY =
  /\b(?:hay|tengo|tenemos|queda|quedan)\s+(?:lugar|horarios?|disponibilidad|turnos?\s+(?:libres?|disponibles?))|\best(?:á|án|a|an)\s+libres?\b|(?<!servicios\s)(?<!servicio\s)\best(?:á|án|a|an)\s+disponibles?\b/iu;
const DATE = /\b(\d{1,2})\/(\d{1,2})\b/g;
const TIME = /\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/g;
const PRICE = /\$\s?(\d[\d.,]*)/g;

const times = (text: string) =>
  [...text.matchAll(TIME)].map(
    ([, hour, minute]) => `${Number(hour)}:${minute}`,
  );
const dates = (text: string) =>
  [...text.matchAll(DATE)].map(
    ([, day, month]) => `${Number(day)}/${Number(month)}`,
  );
const amount = (raw: string) =>
  raw.replace(/[.,]\d{2}(?=\D|$)/, '').replace(/\D/g, '');

/**
 * `supported` is everything the model was shown: tool results, context and
 * the conversation. A time or price found nowhere in it was made up.
 */
export function rejectReply(
  text: string,
  supported: string,
  searched = true,
): ReplyRejection | null {
  const reply = text.trim();
  if (!reply) return 'empty';
  if (reply.length > MAX_REPLY_CHARS) return 'too_long';
  if (INTERNAL.test(reply)) return 'internal';
  if (DONE.some((claim) => claim.test(reply))) return 'false_result';
  if (MONEY_PROMISE.test(reply)) return 'money';
  // Asking is fine; asserting free time without a search is not.
  if (
    !searched &&
    reply
      .split(/(?<=[.!?\n])/)
      .some((part) => !part.includes('?') && AVAILABILITY.test(part))
  )
    return 'unsupported';
  const knownDates = new Set(dates(supported));
  const knownTimes = new Set(times(supported));
  const knownAmounts = new Set(
    [...supported.matchAll(/\d[\d.,]*/g)].map(([raw]) => amount(raw)),
  );
  const invented =
    times(reply).some((time) => !knownTimes.has(time)) ||
    dates(reply).some((date) => !knownDates.has(date)) ||
    [...reply.matchAll(PRICE)].some(
      ([, raw]) => !knownAmounts.has(amount(raw ?? '')),
    );
  return invented ? 'unsupported' : null;
}

/** Forms of tú the models slip in despite the instructions. */
const VOSEO: Record<string, string> = {
  'te refieres': 'te referís',
  quieres: 'querés',
  prefieres: 'preferís',
  puedes: 'podés',
  tienes: 'tenés',
  dime: 'decime',
};
const TUTEO = new RegExp(
  `(?<![\\p{L}])(${Object.keys(VOSEO).join('|')})(?![\\p{L}])`,
  'giu',
);

function voseo(found: string): string {
  const form = VOSEO[found.toLowerCase()]!;
  return found[0] === found[0]!.toLowerCase()
    ? form
    : form[0]!.toUpperCase() + form.slice(1);
}

/** WhatsApp shows plain text; drop the markup models like to add. */
export function plainText(text: string): string {
  return text
    .replace(TUTEO, voseo)
    .replace(/\*\*(.+?)\*\*/gs, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/`/g, '')
    .replace(/[\u202f\u00a0]/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
