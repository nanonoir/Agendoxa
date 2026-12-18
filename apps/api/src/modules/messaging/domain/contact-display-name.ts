// WhatsApp contact display names (BR-CLI-01, T-2).
//
// A display name is untrusted text that may address a person and show in the
// CRM. It is never an identity, a customer full name, a link or an authorization.
// `PUSH_NAME` is the sender's own WhatsApp profile name ("apodo");
// `ADDRESS_BOOK` is the name saved on the business phone ("agendado").

export const CONTACT_DISPLAY_NAME_MAX_LENGTH = 80;

export type ContactDisplayNameSource = 'ADDRESS_BOOK' | 'PUSH_NAME';

export interface ContactDisplayName {
  readonly name: string;
  readonly source: ContactDisplayNameSource;
}

// Line breaks, tabs and Unicode separators become one space before the
// remaining control, format (including bidi), surrogate and private characters
// are dropped.
const SEPARATORS = /[\s\p{Z}]+/gu;
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/gu;

/**
 * Sanitizes a provider-supplied name: no control, format or bidi characters,
 * collapsed whitespace, trimmed, capped at 80 characters. Empty becomes absent.
 */
export function sanitizeContactDisplayName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const cleaned = raw
    .normalize('NFC')
    .replace(SEPARATORS, ' ')
    .replace(UNSAFE, '')
    .replace(SEPARATORS, ' ')
    .trim();
  if (cleaned.length === 0) {
    return undefined;
  }
  const capped = Array.from(cleaned)
    .slice(0, CONTACT_DISPLAY_NAME_MAX_LENGTH)
    .join('')
    .trim();
  return capped.length > 0 ? capped : undefined;
}
