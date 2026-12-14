// Questions about which service or professional was meant, and their answers.
// Only names from authorized data are compared; no aliases or nicknames.

import { NOISE, ORDINALS, plain } from './dialogue-intents.js';

interface Named {
  readonly id: string;
  readonly name: string;
}

const IGNORED = new Set(['de', 'del', 'con', 'el', 'la', 'un', 'una', 'y']);
const words = (text: string) =>
  plain(text)
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !IGNORED.has(word));

/** Services sharing what was said, when no single one matches. */
export function serviceCandidates<T extends Named>(
  wanted: string,
  services: readonly T[],
): T[] {
  const asked = words(wanted);
  if (asked.length === 0) return [];
  return services.filter(({ name }) => {
    const own = words(name);
    return (
      asked.every((word) => own.includes(word)) ||
      own.every((word) => asked.includes(word))
    );
  });
}

function list(names: readonly string[]): string {
  return names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} o ${names.at(-1)}`;
}

export function askService(options: readonly Named[]): string {
  const names = list(options.map(({ name }) => name));
  return options.length === 2 ? `¿Querés ${names}?` : `¿Cuál querés: ${names}?`;
}

export function askProfessional(options: readonly Named[]): string {
  const names = list(options.map(({ name }) => name));
  return options.length === 1
    ? `¿Te referís a ${names}?`
    : `¿Con quién preferís: ${names}? Si te da igual, busco con cualquiera.`;
}

// Anything that asks, refuses or changes the subject is for the model.
const NOT_AN_ANSWER =
  /\b(?:no|ni|tampoco|cuanto|precio|sale|salen|cuesta|vale|dura|cancel\w*|anul\w*)\b/;
const POSITION = new RegExp(
  `^(?:(?:la|el) )?(?:opcion |numero )?(\\d|(?:${ORDINALS.join('|')})[oa]?|ultim[oa])$`,
);
const YES =
  /^(?:si|sisi|sip|dale|ok|oka|claro|obvio|ese|esa)(?: (?:por favor|porfa|porfavor|ese|esa))*$/;

/**
 * The one option the answer names: by position, by a yes when only one was
 * asked, or by a word no other option has while every name word said is its own.
 */
export function pickChoice<T extends Named>(
  text: string,
  options: readonly T[],
  directory: readonly Named[],
): T | undefined {
  const said = plain(text);
  if (options.length === 1 && YES.test(said)) return options[0];
  if (NOT_AN_ANSWER.test(said)) return undefined;
  const position = POSITION.exec(
    said.replace(NOISE, ' ').replace(/\s+/g, ' ').trim(),
  )?.[1];
  if (position) {
    const index = position.startsWith('ultim')
      ? options.length - 1
      : /^\d$/.test(position)
        ? Number(position) - 1
        : ORDINALS.findIndex((stem) => position.startsWith(stem));
    return options[index];
  }
  const known = new Set(directory.flatMap(({ name }) => words(name)));
  const mentioned = words(said).filter((word) => known.has(word));
  const matches = options.filter((option) => {
    const own = words(option.name);
    const others = options
      .filter((item) => item !== option)
      .flatMap(({ name }) => words(name));
    return (
      mentioned.every((word) => own.includes(word)) &&
      mentioned.some((word) => !others.includes(word))
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}
