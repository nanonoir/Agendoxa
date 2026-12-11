import type { ResolvedProfile } from './model-profile.js';
import type { ModelPort, ModelTurn } from './model-port.js';
export type { ModelTurn } from './model-port.js';

export type ModelScript = ModelTurn | { readonly kind: 'throw' | 'slow' };

/** One fake model. Profiles select its script; it never calls a provider. */
export class ScriptedModel implements ModelPort {
  calls = 0;

  constructor(private readonly script?: ModelScript) {}

  async interpret(
    profile: ResolvedProfile,
    signal: AbortSignal,
  ): Promise<ModelTurn> {
    this.calls += 1;
    const script =
      this.script ??
      (profile.profile === 'tools'
        ? {
            kind: 'proposal',
            proposal: { name: 'listServices', arguments: {} },
          }
        : { kind: 'reply' });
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
    return script.kind === 'proposal' ? script : { kind: 'reply' };
  }
}
