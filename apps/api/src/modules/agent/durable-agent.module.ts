import { Module, type DynamicModule } from '@nestjs/common';
import { ConversationRuntimeFacade } from './conversation-runtime.facade.js';
import {
  DURABLE_RUNTIME_OPTIONS,
  DurableConversationRuntime,
  type DurableRuntimeOptions,
} from './runtime/durable-conversation-runtime.js';

export type DurableAgentOptions = Omit<
  DurableRuntimeOptions,
  'checkpointer'
> & {
  connectionString: string;
};

/**
 * Rehearsal composition for one durable executor. AppModule does not import it.
 * `interruptBeforeTool` pauses the first run before the demo tool; it is not
 * an external API. Shutdown aborts runs, drains checkpoint writes, then ends
 * the private pool.
 */
@Module({})
export class DurableAgentModule {
  static register(options: DurableAgentOptions): DynamicModule {
    return {
      module: DurableAgentModule,
      providers: [
        { provide: DURABLE_RUNTIME_OPTIONS, useValue: options },
        DurableConversationRuntime,
        {
          provide: ConversationRuntimeFacade,
          inject: [DurableConversationRuntime],
          useFactory: (runtime: DurableConversationRuntime) =>
            new ConversationRuntimeFacade(runtime),
        },
      ],
      exports: [ConversationRuntimeFacade, DurableConversationRuntime],
    };
  }
}
