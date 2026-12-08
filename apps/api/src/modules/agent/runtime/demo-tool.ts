import { z } from 'zod';

const proposalSchema = z.strictObject({
  name: z.literal('demo_sum'),
  arguments: z.strictObject({
    left: z.number().finite(),
    right: z.number().finite(),
  }),
});

/** Pure stand-in. No I/O, no identity, and no second tool. */
export function demoSum(left: number, right: number): number {
  return left + right;
}

/** Allowlist plus strict arguments. Unknown, identity, or extra fields fail. */
export function acceptDemoProposal(
  input: unknown,
): { left: number; right: number } | null {
  const parsed = proposalSchema.safeParse(input);
  if (!parsed.success) return null;
  return parsed.data.arguments;
}
