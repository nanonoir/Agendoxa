ALTER TABLE "conversation_batches" ADD CONSTRAINT "conversation_batches_tenant_conv_id_key" UNIQUE("tenant_id","conversation_id","id");--> statement-breakpoint
CREATE TYPE "public"."conversation_artifact_kind" AS ENUM('REPLY_DRAFT', 'HANDOFF_SUMMARY');--> statement-breakpoint
CREATE TABLE "conversation_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"kind" "conversation_artifact_kind" NOT NULL,
	"control_revision" text NOT NULL,
	"batch_fingerprint" text NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_artifacts_attempt_key" UNIQUE("tenant_id","conversation_id","batch_id","kind","control_revision"),
	CONSTRAINT "conversation_artifacts_content_bounded" CHECK (length(trim("conversation_artifacts"."content")) > 0 AND length("conversation_artifacts"."content") <= 4096)
);
--> statement-breakpoint
ALTER TABLE "conversation_artifacts" ADD CONSTRAINT "conversation_artifacts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_artifacts" ADD CONSTRAINT "conversation_artifacts_batch_same_conv_fk" FOREIGN KEY ("tenant_id","conversation_id","batch_id") REFERENCES "public"."conversation_batches"("tenant_id","conversation_id","id") ON DELETE restrict ON UPDATE no action;