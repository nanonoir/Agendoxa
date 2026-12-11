CREATE TABLE "agent_batch_histories" (
	"tenant_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"requester_id" uuid NOT NULL,
	"projection" jsonb NOT NULL,
	CONSTRAINT "agent_batch_histories_tenant_id_batch_id_pk" PRIMARY KEY("tenant_id","batch_id"),
	CONSTRAINT "agent_batch_histories_projection_nonempty" CHECK (CASE WHEN jsonb_typeof("agent_batch_histories"."projection") = 'array' THEN jsonb_array_length("agent_batch_histories"."projection") > 0 ELSE false END)
);
--> statement-breakpoint
ALTER TABLE "agent_batch_histories" ADD CONSTRAINT "agent_batch_histories_batch_same_tenant_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."conversation_batches"("tenant_id","id") ON DELETE cascade ON UPDATE no action;