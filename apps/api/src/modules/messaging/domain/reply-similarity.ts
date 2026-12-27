// Near-identical automatic replies (BR-AGT-16). Pure: word sets of two texts,
// compared as intersection over union.

/** Words without case, accents or punctuation. */
function wordSet(text: string): ReadonlySet<string> {
  return new Set(
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
}

/**
 * Whether `text` shares at least `percent` of the combined words with any of
 * `others`. A text without words never matches.
 */
export function isNearDuplicate(
  text: string,
  others: readonly string[],
  percent: number,
): boolean {
  const words = wordSet(text);
  if (words.size === 0) return false;
  return others.some((other) => {
    const compared = wordSet(other);
    let shared = 0;
    for (const word of compared) if (words.has(word)) shared += 1;
    const union = words.size + compared.size - shared;
    // Integers, so that exactly the threshold matches.
    return compared.size > 0 && shared * 100 >= percent * union;
  });
}
