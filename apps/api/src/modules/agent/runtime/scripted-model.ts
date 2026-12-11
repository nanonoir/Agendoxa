import type { ResolvedProfile } from './model-profile.js';
import type { ModelInput, ModelPort, ModelTurn } from './model-port.js';
export type { ModelTurn } from './model-port.js';

export type ModelScript =
  ModelTurn | { readonly kind: 'throw' } | { readonly kind: 'slow' };

/**
 * One fake model. Profiles select its script; it never calls a provider. The
 * step comes from the executed tool count, not from this instance, so a resumed
 * run gets the same turn. A single script is step 0 and then replies.
 */
export class ScriptedModel implements ModelPort {
  calls = 0;

  constructor(private readonly script?: ModelScript | readonly ModelScript[]) {}

  async interpret(
    profile: ResolvedProfile,
    signal: AbortSignal,
    input?: ModelInput,
  ): Promise<ModelTurn> {
    this.calls += 1;
    const configured: ModelScript | readonly ModelScript[] =
      this.script ??
      (profile.profile === 'tools'
        ? {
            kind: 'proposal',
            proposal: { name: 'listServices', arguments: {} },
          }
        : { kind: 'reply' });
    const steps = 'kind' in configured ? [configured] : configured;
    const script: ModelScript = steps[input?.toolCalls ?? 0] ?? {
      kind: 'reply',
    };
    if (script.kind === 'throw') {
      throw new Error('model-error-sentinel-not-stored');
    }
    if (script.kind === 'slow') {
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, 1_000);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      return { kind: 'reply' };
    }
    return script;
  }
}
