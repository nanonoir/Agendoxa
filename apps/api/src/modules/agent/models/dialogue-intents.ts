// Only used to resolve catalog names, never to interpret customer intent.
export const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[¿?¡!,;()]|\.(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
