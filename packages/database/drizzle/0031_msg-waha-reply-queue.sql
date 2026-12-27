CREATE TABLE "connection_pacing" (
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"wake_generation" integer DEFAULT 0 NOT NULL,
	"wake_due_at" timestamp with time zone,
	"known_streak" integer DEFAULT 0 NOT NULL,
	"next_start_at" timestamp with time zone,
	"next_send_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connection_pacing_tenant_id_connection_id_pk" PRIMARY KEY("tenant_id","connection_id"),
	CONSTRAINT "connection_pacing_counters" CHECK ("connection_pacing"."wake_generation" >= 0 AND "connection_pacing"."known_streak" >= 0)
);
--> statement-breakpoint
CREATE TABLE "connection_reply_activity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_identity_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"first_contact" boolean NOT NULL,
	"immediate" boolean DEFAULT false NOT NULL,
	"gap_ms" integer NOT NULL,
	"queued_at" timestamp with time zone,
	"outcome" text,
	"batch_id" uuid,
	"dispatch_id" uuid,
	"attempt_id" uuid,
	"provider_message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connection_reply_activity_valid" CHECK ("connection_reply_activity"."kind" IN ('ADMISSION', 'SUBMISSION', 'NATIVE') AND "connection_reply_activity"."gap_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "conversation_reply_waits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"queued_at" timestamp with time zone NOT NULL,
	"inbound_generation" integer NOT NULL,
	"control_revision" text NOT NULL,
	"quiet_until" timestamp with time zone NOT NULL,
	"urgent_until" timestamp with time zone,
	"regeneration_priority" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_reply_waits_conversation_key" UNIQUE("tenant_id","connection_id","conversation_id")
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_tenant_conn_id_key" UNIQUE("tenant_id","connection_id","id");--> statement-breakpoint
ALTER TABLE "conversation_batches" ALTER COLUMN "deadline_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_batches" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_batches" ADD COLUMN "admission_id" uuid;--> statement-breakpoint
ALTER TABLE "connection_pacing" ADD CONSTRAINT "connection_pacing_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_pacing" ADD CONSTRAINT "connection_pacing_conn_same_tenant_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."channel_connections"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_reply_activity" ADD CONSTRAINT "connection_reply_activity_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_reply_activity" ADD CONSTRAINT "connection_reply_activity_identity_same_conn_fk" FOREIGN KEY ("tenant_id","connection_id","external_identity_id") REFERENCES "public"."channel_external_identities"("tenant_id","connection_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_reply_activity" ADD CONSTRAINT "connection_reply_activity_batch_same_tenant_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."conversation_batches"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_reply_activity" ADD CONSTRAINT "connection_reply_activity_dispatch_same_tenant_fk" FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "public"."outbound_dispatches"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_reply_waits" ADD CONSTRAINT "conversation_reply_waits_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_reply_waits" ADD CONSTRAINT "conversation_reply_waits_conv_same_conn_fk" FOREIGN KEY ("tenant_id","connection_id","conversation_id") REFERENCES "public"."conversations"("tenant_id","connection_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connection_reply_activity_window_idx" ON "connection_reply_activity" USING btree ("tenant_id","connection_id","occurred_at");--> statement-breakpoint
CREATE INDEX "connection_reply_activity_identity_idx" ON "connection_reply_activity" USING btree ("tenant_id","connection_id","external_identity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connection_reply_activity_admission_key" ON "connection_reply_activity" USING btree ("batch_id") WHERE "connection_reply_activity"."kind" = 'ADMISSION';--> statement-breakpoint
CREATE UNIQUE INDEX "connection_reply_activity_submission_key" ON "connection_reply_activity" USING btree ("attempt_id") WHERE "connection_reply_activity"."kind" = 'SUBMISSION';--> statement-breakpoint
CREATE UNIQUE INDEX "connection_reply_activity_native_key" ON "connection_reply_activity" USING btree ("connection_id","provider_message_id") WHERE "connection_reply_activity"."kind" = 'NATIVE';--> statement-breakpoint
CREATE INDEX "conversation_reply_waits_queue_idx" ON "conversation_reply_waits" USING btree ("tenant_id","connection_id","queued_at","id");--> statement-breakpoint
CREATE INDEX "conversation_reply_waits_due_idx" ON "conversation_reply_waits" USING btree ("tenant_id","connection_id","quiet_until");