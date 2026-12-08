import { z } from 'zod';

const profileSchema = z.strictObject({
  provider: z.literal('fake'),
  model: z.literal('scripted-v1'),
  profile: z.enum(['direct', 'calculator']),
});

export type ResolvedProfile = z.infer<typeof profileSchema>;

/**
 * Resolves one explicit fake provider/model/profile triple.
 * Unknown identity, a second implementation, or extra fields fail here.
 */
export function resolveAgentProfile(input: unknown): ResolvedProfile {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error('Unknown agent profile');
  }
  return parsed.data;
}
