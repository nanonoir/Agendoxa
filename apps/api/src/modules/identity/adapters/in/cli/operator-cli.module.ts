import { Module } from '@nestjs/common';
import { IdentityModule } from '../../../index.js';

/**
 * Explicit composition of the local operator console. Identity is registered
 * without `http`: no controller, no route and no listener exist in this
 * context. Interactive and sequential, so the bounds are minimal.
 */
@Module({
  imports: [
    IdentityModule.register({
      bcrypt: { concurrency: 1, queueSize: 0, waitMs: 30_000 },
      admission: { maxKeys: 1, maxInflight: 1, maxWaitMs: 1_000 },
    }),
  ],
})
export class OperatorCliModule {}
