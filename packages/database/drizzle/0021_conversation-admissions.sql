CREATE TABLE "conversation_admissions" (
	"tenant_id" uuid NOT NULL,
	"requester_id" uuid NOT NULL,
	"command" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"input_fingerprint" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"source_message_ids" jsonb NOT NULL,
	"control_revision" text NOT NULL,
	"admitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_admissions_pk" PRIMARY KEY("tenant_id","requester_id","command","operation_id"),
	CONSTRAINT "conversation_admissions_intent_key" UNIQUE("tenant_id","conversation_id","batch_id","command","input_fingerprint"),
	CONSTRAINT "conversation_admissions_command_without_proof" CHECK ("conversation_admissions"."command" = 'createHold'),
	CONSTRAINT "conversation_admissions_sources_nonempty" CHECK (CASE WHEN jsonb_typeof("conversation_admissions"."source_message_ids") = 'array' THEN jsonb_array_length("conversation_admissions"."source_message_ids") > 0 ELSE false END)
);
--> statement-breakpoint
ALTER TABLE "conversation_admissions" ADD CONSTRAINT "conversation_admissions_batch_same_conv_fk" FOREIGN KEY ("tenant_id","conversation_id","batch_id") REFERENCES "public"."conversation_batches"("tenant_id","conversation_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_admissions" ADD CONSTRAINT "conversation_admissions_requester_same_tenant_fk" FOREIGN KEY ("tenant_id","requester_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE restrict ON UPDATE no action;