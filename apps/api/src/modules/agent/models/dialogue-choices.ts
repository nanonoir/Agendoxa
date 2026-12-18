// Questions about which service or professional was meant. Only names from
// authorized data are compared; the answer is read by the model, not here.

import { plain } from './dialogue-intents.js';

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
