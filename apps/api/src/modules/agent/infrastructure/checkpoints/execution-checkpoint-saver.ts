import { AsyncLocalStorage } from 'node:async_hooks';
import {
  BaseCheckpointSaver,
  type CheckpointTuple,
} from '@langchain/langgraph';

const CLOSED = 'Checkpoint scope closed';

/**
 * One graph invocation. LangGraph waits for writes with Promise.all, which
 * rejects on the first failure and can leave another write running. Seal
 * waits for every started write, then refuses anything later.
 */
class WriteScope {
  private readonly pending = new Set<Promise<unknown>>();
  private sealed = false;

  constructor(
    private readonly storage: BaseCheckpointSaver,
    private readonly threadId: string,
    private readonly batchId: string,
    private readonly retiring: boolean,
  ) {}

  put(...args: Parameters<BaseCheckpointSaver['put']>) {
    const [config, checkpoint, metadata, versions] = args;
    this.assertThread(config.configurable?.thread_id);
    const indexed = {
      ...metadata,
      agentBatchId: this.batchId,
      agentRetiredBatchId: this.retiring ? this.batchId : null,
    };
    return this.track(() =>
      this.storage.put(config, checkpoint, indexed, versions),
    );
  }

  putWrites(...args: Parameters<BaseCheckpointSaver['putWrites']>) {
    this.assertThread(args[0].configurable?.thread_id);
    return this.track(() => this.storage.putWrites(...args));
  }

  deleteThread(threadId: string) {
    this.assertThread(threadId);
    return this.track(() => this.storage.deleteThread(threadId));
  }

  async sealAndDrain(): Promise<void> {
    this.sealed = true;
    await Promise.allSettled(this.pending);
  }

  private assertThread(threadId: unknown): void {
    if (this.sealed || threadId !== this.threadId) throw new Error(CLOSED);
  }

  private track<T>(write: () => Promise<T>): Promise<T> {
    if (this.sealed) return Promise.reject(new Error(CLOSED));
    const result = write();
    this.pending.add(result);
    return result.then(
      (value) => {
        this.pending.delete(result);
        return value;
      },
      (error: unknown) => {
        this.pending.delete(result);
        throw error;
      },
    );
  }
}

/** Graph checkpointer. Writes exist only inside {@link ExecutionCheckpointSaver.run}. */
export class ExecutionCheckpointSaver extends BaseCheckpointSaver {
  private readonly scopes = new AsyncLocalStorage<WriteScope>();

  constructor(private readonly storage: BaseCheckpointSaver) {
    super(storage.serde);
  }

  run<T>(
    threadId: string,
    batchId: string,
    body: () => Promise<T>,
    retiring = false,
  ): Promise<T> {
    const scope = new WriteScope(this.storage, threadId, batchId, retiring);
    return this.scopes.run(scope, async () => {
      try {
        return await body();
      } finally {
        await scope.sealAndDrain();
      }
    });
  }

  /** Looks for a previously seen batch without allowing arbitrary replay. */
  async hasBatch(threadId: string, batchId: string): Promise<boolean> {
    const tuples = this.list(
      { configurable: { thread_id: threadId, checkpoint_ns: '' } },
      { filter: { agentBatchId: batchId }, limit: 1 },
    );
    try {
      return !(await tuples.next()).done;
    } finally {
      await tuples.return(undefined);
    }
  }

  getTuple(
    ...args: Parameters<BaseCheckpointSaver['getTuple']>
  ): Promise<CheckpointTuple | undefined> {
    if (!threadIdOf(args[0])) return Promise.resolve(undefined);
    return this.storage.getTuple(...args);
  }

  async *list(
    ...args: Parameters<BaseCheckpointSaver['list']>
  ): AsyncGenerator<CheckpointTuple> {
    if (!threadIdOf(args[0])) return;
    yield* this.storage.list(...args);
  }

  getNextVersion(...args: Parameters<BaseCheckpointSaver['getNextVersion']>) {
    return this.storage.getNextVersion(...args);
  }

  async put(...args: Parameters<BaseCheckpointSaver['put']>) {
    return this.scope().put(...args);
  }

  async putWrites(...args: Parameters<BaseCheckpointSaver['putWrites']>) {
    return this.scope().putWrites(...args);
  }

  async deleteThread(threadId: string) {
    return this.scope().deleteThread(threadId);
  }

  private scope(): WriteScope {
    const scope = this.scopes.getStore();
    if (!scope) throw new Error(CLOSED);
    return scope;
  }
}

function threadIdOf(
  config: Parameters<BaseCheckpointSaver['getTuple']>[0],
): string | undefined {
  const threadId = config.configurable?.thread_id;
  return typeof threadId === 'string' && threadId.length > 0
    ? threadId
    : undefined;
}
