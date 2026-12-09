import { MemorySaver } from '@langchain/langgraph';
import { Module } from '@nestjs/common';
import { ConversationRuntimeFacade } from './conversation-runtime.facade.js';
import { GraphConversationRuntime } from './runtime/conversation-graph.js';

@Module({
  providers: [
    {
      provide: ConversationRuntimeFacade,
      useFactory: () =>
        new ConversationRuntimeFacade(
          new GraphConversationRuntime({
            checkpointer: new MemorySaver(),
            profile: {
              provider: process.env.AGENT_PROVIDER ?? 'fake',
              model: process.env.AGENT_MODEL ?? 'scripted-v1',
              profile: process.env.AGENT_PROFILE ?? 'direct',
            },
          }),
        ),
    },
  ],
  exports: [ConversationRuntimeFacade],
})
export class AgentModule {}
