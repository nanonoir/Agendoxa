import { MemorySaver } from '@langchain/langgraph';
import { Module } from '@nestjs/common';
import { ConversationRuntimeFacade } from './conversation-runtime.facade.js';
import { readAgentModelConfig } from './models/agent-model-config.js';
import { GraphConversationRuntime } from './runtime/conversation-graph.js';
import { ModelNotCalled, type ModelPort } from './runtime/model-port.js';
import { ScriptedModel } from './runtime/scripted-model.js';

/** A real model needs the context, budget and gates of the workflow module. */
const unavailableModel: ModelPort = {
  interpret: () => Promise.reject(new ModelNotCalled('not_configured')),
};

@Module({
  providers: [
    {
      provide: ConversationRuntimeFacade,
      useFactory: () => {
        const config = readAgentModelConfig();
        return new ConversationRuntimeFacade(
          new GraphConversationRuntime({
            checkpointer: new MemorySaver(),
            profile: config.profile,
            model:
              config.provider.kind === 'scripted'
                ? new ScriptedModel()
                : unavailableModel,
          }),
        );
      },
    },
  ],
  exports: [ConversationRuntimeFacade],
})
export class AgentModule {}
