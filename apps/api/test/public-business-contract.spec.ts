import { readFileSync } from 'node:fs';
import {
  publicBusinessProfileSchema,
  publicLocationSchema,
  publicWhatsappLinkSchema,
  weeklyHoursSchema,
} from '@agendoxa/shared';

// IAM-05 (#84): scrubbed synthetic fixtures keep matching the OpenAPI
// `PublicBusinessProfile` wire (CON-02 §7.2, MSG-01 API-DM-27).
const data = JSON.parse(
  readFileSync(
    new URL(
      '../../../packages/shared/fixtures/public-business-profile.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  full: Record<string, unknown>;
  minimal: Record<string, unknown>;
  invalid: Record<string, unknown>;
};

describe('IAM-05 public business profile contract', () => {
  it('validates the full and minimal fixtures unchanged', () => {
    for (const profile of [data.full, data.minimal]) {
      expect(publicBusinessProfileSchema.parse(profile)).toEqual(profile);
    }
    expect(data.minimal.location).toBeNull();
  });

  it('is strict: no extra or missing keys', () => {
    for (const key of ['extraField', 'missingLocation']) {
      expect(
        publicBusinessProfileSchema.safeParse(data.invalid[key]).success,
        key,
      ).toBe(false);
    }
  });

  it('accepts only safe wa.me links with a consistent scope', () => {
    for (const key of [
      'plusInWhatsappUrl',
      'httpWhatsappUrl',
      'generalWithResources',
      'resourceWithoutResources',
    ]) {
      expect(
        publicWhatsappLinkSchema.safeParse(data.invalid[key]).success,
        key,
      ).toBe(false);
    }
    // A connection id never reaches the wire: the shared MSG-04 shape drops it.
    expect(
      publicWhatsappLinkSchema.parse(data.invalid.linkWithConnectionId),
    ).not.toHaveProperty('connectionId');
  });

  it('accepts only https maps links and local times', () => {
    expect(
      publicLocationSchema.safeParse(data.invalid.httpMapsUrl).success,
    ).toBe(false);
    for (const key of ['badHours', 'midnightStart', 'badEnd']) {
      expect(weeklyHoursSchema.safeParse(data.invalid[key]).success, key).toBe(
        false,
      );
    }
  });
});
