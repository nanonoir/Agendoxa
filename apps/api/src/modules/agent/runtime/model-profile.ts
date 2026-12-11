import { z } from 'zod';

const profileSchema = z.discriminatedUnion('provider', [
  z.strictObject({
    provider: z.literal('fake'),
    model: z.literal('scripted-v1'),
    profile: z.enum(['direct', 'tools']),
  }),
  z.strictObject({
    provider: z.literal('groq'),
    model: z.literal('openai/gpt-oss-20b'),
    profile: z.literal('dialogue'),
  }),
  z.strictObject({
    provider: z.literal('openai'),
    model: z.literal('gpt-6-luna'),
    profile: z.literal('dialogue'),
  }),
]);

export type ResolvedProfile = z.infer<typeof profileSchema>;

/**
 * Resolves one of the approved provider/model/profile triples (D6).
 * Unknown identity, a substitute model, or extra fields fail here.
 */
export function resolveAgentProfile(input: unknown): ResolvedProfile {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error('Unknown agent profile');
  }
  return parsed.data;
}
