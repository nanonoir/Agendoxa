# Agent checkpoints

AGT-01 does not enable durable execution for WhatsApp or any real consumer. A checkpoint stores runtime progress, not delivery, booking or command confirmation.

## Provision before constructing the durable module

1. Use PostgreSQL 18. Have the database operator create a dedicated runtime login with no role memberships, no members able to inherit or assume it, no elevated privileges, and no access to business tables. Keep its credentials separate from the provisioner. Do not copy either connection URL into command lines, shell history, committed files or logs.
2. Build the API. Supply `AGENT_CHECKPOINT_PROVISION_URL` and `AGENT_CHECKPOINT_RUNTIME_ROLE` through the operator's environment, then run `pnpm --filter @agendoxa/api agent:provision-checkpoints`. The provision identity owns `agent_checkpoints`; the runtime role gets schema `USAGE` and `SELECT`, `INSERT`, `UPDATE`, `DELETE` only on the three saver data tables. It cannot read `checkpoint_migrations` and does not run `setup()`.
3. Check effective permissions, including grants to `PUBLIC`, before using a non-disposable database. Confirm the runtime role can read and write checkpoints but cannot create objects, alter the journal, or read or write business data. Provisioning does not change permissions outside its dedicated schema.

The pinned saver owns its migration journal inside `agent_checkpoints`. A nonblocking advisory lock on the provisioning session prevents two operators from running its DDL simultaneously; this is not a lock for runtime executions. Keep the durable executor stopped during provisioning. After a partial failure, keep it stopped, back up non-disposable data, and inspect the journal and schema against the exact pinned saver before retrying. Never edit the journal or drop a non-disposable schema as automatic recovery. Coordinate ordering and permissions with platform before real integration.

## Replace the runtime role manually

1. Stop admitting work, drain the active executor and stop it. Close any remaining sessions of the old runtime role.
2. As the schema owner, remove the old role's grants **only in `agent_checkpoints`**:

   ```sql
   REVOKE ALL ON ALL TABLES IN SCHEMA agent_checkpoints FROM old_runtime_role;
   REVOKE ALL ON SCHEMA agent_checkpoints FROM old_runtime_role;
   ```

   Check for column grants and effective access through memberships or `PUBLIC`; remove the offending grants on the checkpoint objects before continuing. Do not change privileges on business objects.
3. Provision with `AGENT_CHECKPOINT_RUNTIME_ROLE` set to the new dedicated role. Provisioning rejects overlapping access and does not grant the new role anything on rejection. Verify the old role has no checkpoint permissions and the new role has only the permissions listed above before starting the executor.

## One active executor

The local rehearsal registers `DurableAgentModule` explicitly with the runtime connection URL, the validated fake model profile and a trusted control check. `AppModule` still uses `MemorySaver`. The durable pool defaults to two connections and accepts a limit between one and four. Purge is denied unless a trusted owner supplies an authorization check.

Independent threads can run concurrently. Stop admitting work and wait for the process to terminate before starting its replacement; never overlap durable executors during a rolling deployment. Recovery uses a new graph and pool and revalidates the batch against the stored state. Guessing a thread or checkpoint ID grants nothing. Redelivering the latest finished batch fails as `unavailable`, and a historical batch is `superseded`; neither re-creates an artifact. Messaging must agree how it reconciles a result already prepared before the caller heard back.

An empty `next` does not mean a thread is finished: pending tasks may still hold saved writes. The same batch resumes them. A new batch can retire abandoned work without running any node or purging the thread only if checkpoint ownership agrees and the trusted batch owner can supply the original batch through `resolvePendingBatch`. If either check fails, the checkpoint stays in place and the new batch does not run.

Batching, draft ownership, handoff and dispatch stay with messaging. Purge is a scoped internal operation, not a deletion workflow for drafts, backups or domain data. No automatic retention scheduler is enabled. Review TD-06 before real customer data and resolve TD-07 before allowing multiple durable executors.
