ALTER TABLE "conversation_artifacts" ADD CONSTRAINT "conversation_artifacts_tenant_conv_batch_id_key" UNIQUE("tenant_id","conversation_id","batch_id","id");--> statement-breakpoint
CREATE TABLE "conversation_confirmations" (
	"tenant_id" uuid NOT NULL,
	"confirmation_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"requester_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"command" text NOT NULL,
	"action" jsonb NOT NULL,
	"terms_fingerprint" text NOT NULL,
	"late_acceptance_id" uuid,
	"late_notice" text,
	"expires_at" timestamp with time zone NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"artifact_id" uuid,
	"presented_text" text,
	"dispatch_id" uuid,
	"superseded_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"consumed_operation_id" uuid,
	"consumed_message_id" uuid,
	CONSTRAINT "conversation_confirmations_pk" PRIMARY KEY("tenant_id","confirmation_id"),
	CONSTRAINT "conversation_confirmations_late_acceptance_key" UNIQUE("tenant_id","late_acceptance_id"),
	CONSTRAINT "conversation_confirmations_command" CHECK ("conversation_confirmations"."command" IN ('confirmHoldWithoutDeposit', 'cancelOwnBooking', 'rescheduleOwnBooking') AND "conversation_confirmations"."action" ->> 'command' IS NOT DISTINCT FROM "conversation_confirmations"."command"),
	CONSTRAINT "conversation_confirmations_terms_sha256" CHECK ("conversation_confirmations"."terms_fingerprint" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "conversation_confirmations_late_pair" CHECK (("conversation_confirmations"."late_acceptance_id" IS NULL) = ("conversation_confirmations"."late_notice" IS NULL)),
	CONSTRAINT "conversation_confirmations_presentation" CHECK (("conversation_confirmations"."artifact_id" IS NULL) = ("conversation_confirmations"."presented_text" IS NULL) AND ("conversation_confirmations"."dispatch_id" IS NULL OR "conversation_confirmations"."artifact_id" IS NOT NULL)),
	CONSTRAINT "conversation_confirmations_consumption" CHECK (num_nulls("conversation_confirmations"."consumed_at", "conversation_confirmations"."consumed_operation_id", "conversation_confirmations"."consumed_message_id") IN (0, 3) AND ("conversation_confirmations"."consumed_at" IS NULL OR ("conversation_confirmations"."superseded_at" IS NULL AND "conversation_confirmations"."dispatch_id" IS NOT NULL)))
);
--> statement-breakpoint
ALTER TABLE "conversation_admissions" DROP CONSTRAINT "conversation_admissions_command_without_proof";--> statement-breakpoint
ALTER TABLE "conversation_admissions" ADD COLUMN "admission_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_admissions" ADD COLUMN "confirmation_id" uuid;--> statement-breakpoint
ALTER TABLE "conversation_confirmations" ADD CONSTRAINT "conversation_confirmations_batch_same_conv_fk" FOREIGN KEY ("tenant_id","conversation_id","batch_id") REFERENCES "public"."conversation_batches"("tenant_id","conversation_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_confirmations" ADD CONSTRAINT "conversation_confirmations_conn_same_tenant_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."channel_connections"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_confirmations" ADD CONSTRAINT "conversation_confirmations_requester_same_tenant_fk" FOREIGN KEY ("tenant_id","requester_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_confirmations" ADD CONSTRAINT "conversation_confirmations_artifact_same_batch_fk" FOREIGN KEY ("tenant_id","conversation_id","batch_id","artifact_id") REFERENCES "public"."conversation_artifacts"("tenant_id","conversation_id","batch_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_confirmations" ADD CONSTRAINT "conversation_confirmations_dispatch_same_tenant_fk" FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "public"."outbound_dispatches"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_confirmations" ADD CONSTRAINT "conversation_confirmations_reply_same_tenant_fk" FOREIGN KEY ("tenant_id","consumed_message_id") REFERENCES "public"."messages"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_confirmations_conv_idx" ON "conversation_confirmations" USING btree ("tenant_id","conversation_id","batch_id");--> statement-breakpoint
ALTER TABLE "conversation_admissions" ADD CONSTRAINT "conversation_admissions_confirmation_fk" FOREIGN KEY ("tenant_id","confirmation_id") REFERENCES "public"."conversation_confirmations"("tenant_id","confirmation_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_admissions" ADD CONSTRAINT "conversation_admissions_operation_key" UNIQUE("tenant_id","operation_id");--> statement-breakpoint
ALTER TABLE "conversation_admissions" ADD CONSTRAINT "conversation_admissions_admission_key" UNIQUE("tenant_id","admission_id");--> statement-breakpoint
ALTER TABLE "conversation_admissions" ADD CONSTRAINT "conversation_admissions_confirmation_key" UNIQUE("tenant_id","confirmation_id");--> statement-breakpoint
ALTER TABLE "conversation_admissions" ADD CONSTRAINT "conversation_admissions_command_without_proof" CHECK (("conversation_admissions"."command" = 'createHold' AND "conversation_admissions"."confirmation_id" IS NULL) OR ("conversation_admissions"."command" IN ('confirmHoldWithoutDeposit', 'cancelOwnBooking', 'rescheduleOwnBooking') AND "conversation_admissions"."confirmation_id" IS NOT NULL));