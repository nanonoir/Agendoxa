CREATE TYPE "public"."channel_connection_status" AS ENUM('CONNECTED', 'AWAITING_QR', 'DISCONNECTED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."channel_lifecycle" AS ENUM('ACTIVE', 'PAUSED', 'RETIRED');--> statement-breakpoint
CREATE TYPE "public"."channel_provider" AS ENUM('WAHA');--> statement-breakpoint
CREATE TYPE "public"."channel_scope_kind" AS ENUM('GENERAL', 'RESOURCES');--> statement-breakpoint
CREATE TYPE "public"."conversation_batch_status" AS ENUM('READY', 'RUNNING', 'COMPLETED', 'SUPERSEDED', 'HANDED_OFF', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."conversation_control_mode" AS ENUM('AI', 'HUMAN');--> statement-breakpoint
CREATE TYPE "public"."conversation_handoff_kind" AS ENUM('NONE', 'TIMED', 'INDEFINITE');--> statement-breakpoint
CREATE TYPE "public"."message_author_kind" AS ENUM('CUSTOMER', 'AI', 'HUMAN', 'AMBIGUOUS', 'UNRESOLVED', 'SYSTEM');--> statement-breakpoint
CREATE TYPE "public"."message_content_kind" AS ENUM('TEXT', 'IMAGE', 'PDF', 'UNSUPPORTED');--> statement-breakpoint
CREATE TYPE "public"."message_direction" AS ENUM('INBOUND', 'OUTBOUND');--> statement-breakpoint
CREATE TYPE "public"."outbound_dispatch_status" AS ENUM('PENDING_SEND', 'SUBMITTING', 'ACCEPTED', 'DELIVERED', 'READ', 'REJECTED', 'FAILED_DEFINITIVE', 'FAILED_UNCERTAIN', 'UNKNOWN', 'SUPPRESSED');--> statement-breakpoint
CREATE TYPE "public"."outbound_source_kind" AS ENUM('AI_REPLY', 'CRM_MANUAL');--> statement-breakpoint
CREATE TYPE "public"."timeliness_basis" AS ENUM('PROVIDER_SENT_AT', 'RECEIVED_AT');--> statement-breakpoint
CREATE TABLE "channel_connection_credentials" (
	"connection_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"credential_ref" text NOT NULL,
	"active_secret_encrypted" text NOT NULL,
	"previous_secret_encrypted" text,
	"previous_secret_expires_at" timestamp with time zone,
	"rotated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_connection_credentials_rotation_bounded" CHECK ("channel_connection_credentials"."previous_secret_encrypted" IS NULL OR "channel_connection_credentials"."previous_secret_expires_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "channel_connection_resources" (
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"resource_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_connection_resources_connection_id_resource_id_pk" PRIMARY KEY("connection_id","resource_id")
);
--> statement-breakpoint
CREATE TABLE "channel_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"label" text NOT NULL,
	"provider" "channel_provider" DEFAULT 'WAHA' NOT NULL,
	"provider_instance_key" text NOT NULL,
	"phone_number" text NOT NULL,
	"scope_kind" "channel_scope_kind" NOT NULL,
	"lifecycle" "channel_lifecycle" DEFAULT 'ACTIVE' NOT NULL,
	"connection_status" "channel_connection_status" DEFAULT 'AWAITING_QR' NOT NULL,
	"last_error_code" text,
	"is_public" boolean DEFAULT true NOT NULL,
	"ai_enabled" boolean DEFAULT true NOT NULL,
	"handoff_preset_minutes" integer DEFAULT 30 NOT NULL,
	"ambiguity_suspension_enabled" boolean DEFAULT true NOT NULL,
	"webhook_credential_ref" text NOT NULL,
	"paused_at" timestamp with time zone,
	"retired_at" timestamp with time zone,
	"last_connected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_connections_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "channel_connections_label_length" CHECK (length(trim("channel_connections"."label")) > 0 AND length(trim("channel_connections"."label")) <= 80),
	CONSTRAINT "channel_connections_phone_e164" CHECK ("channel_connections"."phone_number" ~ '^[+][1-9][0-9]{1,14}$'),
	CONSTRAINT "channel_connections_instance_not_blank" CHECK (length(trim("channel_connections"."provider_instance_key")) > 0),
	CONSTRAINT "channel_connections_credential_ref_not_blank" CHECK (length(trim("channel_connections"."webhook_credential_ref")) > 0),
	CONSTRAINT "channel_connections_handoff_preset_valid" CHECK ("channel_connections"."handoff_preset_minutes" IN (15, 30, 60)),
	CONSTRAINT "channel_connections_lifecycle_timestamps" CHECK (("channel_connections"."lifecycle" = 'ACTIVE' AND "channel_connections"."paused_at" IS NULL AND "channel_connections"."retired_at" IS NULL) OR ("channel_connections"."lifecycle" = 'PAUSED' AND "channel_connections"."paused_at" IS NOT NULL AND "channel_connections"."retired_at" IS NULL) OR ("channel_connections"."lifecycle" = 'RETIRED' AND "channel_connections"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "channel_external_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"provider" "channel_provider" DEFAULT 'WAHA' NOT NULL,
	"external_sender_id" text NOT NULL,
	"verified_phone_e164" text,
	"customer_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_external_identities_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "channel_external_identities_conn_sender_key" UNIQUE("connection_id","external_sender_id"),
	CONSTRAINT "channel_external_identities_sender_not_blank" CHECK (length(trim("channel_external_identities"."external_sender_id")) > 0),
	CONSTRAINT "channel_external_identities_phone_e164" CHECK ("channel_external_identities"."verified_phone_e164" IS NULL OR "channel_external_identities"."verified_phone_e164" ~ '^[+][1-9][0-9]{1,14}$')
);
--> statement-breakpoint
CREATE TABLE "conversation_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"inbound_generation" integer NOT NULL,
	"control_revision" text NOT NULL,
	"message_ids" jsonb NOT NULL,
	"status" "conversation_batch_status" DEFAULT 'READY' NOT NULL,
	"draft_id" uuid,
	"draft_text" text,
	"summary_id" uuid,
	"failure_code" text,
	"deadline_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_batches_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "conversation_batches_conv_gen_key" UNIQUE("conversation_id","inbound_generation")
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_identity_id" uuid NOT NULL,
	"external_sender_id" text NOT NULL,
	"customer_id" uuid,
	"control_mode" "conversation_control_mode" DEFAULT 'AI' NOT NULL,
	"handoff_kind" "conversation_handoff_kind" DEFAULT 'NONE' NOT NULL,
	"handoff_expires_at" timestamp with time zone,
	"handoff_generation" integer DEFAULT 0 NOT NULL,
	"taken_over_by_membership_id" uuid,
	"last_human_reply_at" timestamp with time zone,
	"last_handback_at" timestamp with time zone,
	"ambiguity_suspended" boolean DEFAULT false NOT NULL,
	"ambiguity_suspended_at" timestamp with time zone,
	"ambiguity_reason" text,
	"escalation_reason" text,
	"escalation_summary" text,
	"control_revision" integer DEFAULT 1 NOT NULL,
	"inbound_generation" integer DEFAULT 0 NOT NULL,
	"group_job_id" uuid,
	"ai_return_job_id" uuid,
	"active_batch_id" uuid,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "conversations_conn_sender_key" UNIQUE("connection_id","external_sender_id"),
	CONSTRAINT "conversations_handoff_state_consistent" CHECK (("conversations"."control_mode" = 'AI' AND "conversations"."handoff_kind" = 'NONE' AND "conversations"."handoff_expires_at" IS NULL) OR ("conversations"."control_mode" = 'HUMAN' AND "conversations"."handoff_kind" = 'TIMED' AND "conversations"."handoff_expires_at" IS NOT NULL) OR ("conversations"."control_mode" = 'HUMAN' AND "conversations"."handoff_kind" = 'INDEFINITE' AND "conversations"."handoff_expires_at" IS NULL)),
	CONSTRAINT "conversations_ambiguity_consistent" CHECK (("conversations"."ambiguity_suspended" = false AND "conversations"."ambiguity_suspended_at" IS NULL) OR ("conversations"."ambiguity_suspended" = true AND "conversations"."ambiguity_suspended_at" IS NOT NULL)),
	CONSTRAINT "conversations_revisions_nonnegative" CHECK ("conversations"."control_revision" >= 1 AND "conversations"."handoff_generation" >= 0 AND "conversations"."inbound_generation" >= 0)
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"direction" "message_direction" NOT NULL,
	"author_kind" "message_author_kind" NOT NULL,
	"technical_origin" text NOT NULL,
	"authorship_evidence" text NOT NULL,
	"author_membership_id" uuid,
	"provider_message_id" text,
	"quoted_provider_message_id" text,
	"content_kind" "message_content_kind" NOT NULL,
	"body" text,
	"media_ref" text,
	"declared_mime_type" text,
	"provider_content_type" text,
	"provider_sent_at" timestamp with time zone,
	"received_at" timestamp with time zone NOT NULL,
	"timeliness_instant" timestamp with time zone NOT NULL,
	"timeliness_basis" timeliness_basis NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"eligible_for_ai" boolean DEFAULT false NOT NULL,
	"batch_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "outbound_dispatches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid,
	"batch_id" uuid,
	"source_kind" "outbound_source_kind" NOT NULL,
	"author_membership_id" uuid,
	"recipient_external_id" text NOT NULL,
	"body" text NOT NULL,
	"attempt_id" uuid NOT NULL,
	"correlation_ref" uuid NOT NULL,
	"authorization_revision" text NOT NULL,
	"dispatch_status" "outbound_dispatch_status" DEFAULT 'PENDING_SEND' NOT NULL,
	"suppression_reason" text,
	"rejection_code" text,
	"provider_message_id" text,
	"needs_attention" boolean DEFAULT false NOT NULL,
	"delivery_contradiction" boolean DEFAULT false NOT NULL,
	"idempotency_key" text,
	"submitted_at" timestamp with time zone,
	"last_status_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbound_dispatches_attempt_id_unique" UNIQUE("attempt_id"),
	CONSTRAINT "outbound_dispatches_correlation_ref_unique" UNIQUE("correlation_ref"),
	CONSTRAINT "outbound_dispatches_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "outbound_dispatches_suppression_reason_required" CHECK ("outbound_dispatches"."dispatch_status" <> 'SUPPRESSED' OR "outbound_dispatches"."suppression_reason" IS NOT NULL),
	CONSTRAINT "outbound_dispatches_source_author_consistent" CHECK (("outbound_dispatches"."source_kind" = 'CRM_MANUAL' AND "outbound_dispatches"."author_membership_id" IS NOT NULL) OR ("outbound_dispatches"."source_kind" = 'AI_REPLY' AND "outbound_dispatches"."author_membership_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "channel_connection_credentials" ADD CONSTRAINT "channel_connection_credentials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_connection_credentials" ADD CONSTRAINT "channel_connection_credentials_conn_same_tenant_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."channel_connections"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_connection_resources" ADD CONSTRAINT "channel_connection_resources_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_connection_resources" ADD CONSTRAINT "channel_connection_resources_conn_same_tenant_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."channel_connections"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_connection_resources" ADD CONSTRAINT "channel_connection_resources_res_same_tenant_fk" FOREIGN KEY ("tenant_id","resource_id") REFERENCES "public"."resources"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD CONSTRAINT "channel_connections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_external_identities" ADD CONSTRAINT "channel_external_identities_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_external_identities" ADD CONSTRAINT "channel_external_identities_conn_same_tenant_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."channel_connections"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_external_identities" ADD CONSTRAINT "channel_external_identities_customer_same_tenant_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_batches" ADD CONSTRAINT "conversation_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_batches" ADD CONSTRAINT "conversation_batches_conn_same_tenant_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."channel_connections"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_batches" ADD CONSTRAINT "conversation_batches_conv_same_tenant_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "public"."conversations"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_conn_same_tenant_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."channel_connections"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_identity_same_tenant_fk" FOREIGN KEY ("tenant_id","external_identity_id") REFERENCES "public"."channel_external_identities"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_customer_same_tenant_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_takeover_member_same_tenant_fk" FOREIGN KEY ("tenant_id","taken_over_by_membership_id") REFERENCES "public"."tenant_memberships"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conn_same_tenant_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."channel_connections"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conv_same_tenant_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "public"."conversations"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_author_member_same_tenant_fk" FOREIGN KEY ("tenant_id","author_membership_id") REFERENCES "public"."tenant_memberships"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_batch_same_tenant_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."conversation_batches"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD CONSTRAINT "outbound_dispatches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD CONSTRAINT "outbound_dispatches_conn_same_tenant_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."channel_connections"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD CONSTRAINT "outbound_dispatches_conv_same_tenant_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "public"."conversations"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD CONSTRAINT "outbound_dispatches_msg_same_tenant_fk" FOREIGN KEY ("tenant_id","message_id") REFERENCES "public"."messages"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD CONSTRAINT "outbound_dispatches_batch_same_tenant_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."conversation_batches"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD CONSTRAINT "outbound_dispatches_author_same_tenant_fk" FOREIGN KEY ("tenant_id","author_membership_id") REFERENCES "public"."tenant_memberships"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_connection_resources_tenant_conn_idx" ON "channel_connection_resources" USING btree ("tenant_id","connection_id");--> statement-breakpoint
CREATE INDEX "channel_connections_tenant_lifecycle_idx" ON "channel_connections" USING btree ("tenant_id","lifecycle");--> statement-breakpoint
CREATE INDEX "channel_connections_provider_instance_idx" ON "channel_connections" USING btree ("provider","provider_instance_key");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_connections_active_paused_phone_key" ON "channel_connections" USING btree ("phone_number") WHERE "channel_connections"."lifecycle" IN ('ACTIVE', 'PAUSED');--> statement-breakpoint
CREATE UNIQUE INDEX "channel_connections_active_paused_instance_key" ON "channel_connections" USING btree ("provider","provider_instance_key") WHERE "channel_connections"."lifecycle" IN ('ACTIVE', 'PAUSED');--> statement-breakpoint
CREATE INDEX "channel_external_identities_tenant_customer_idx" ON "channel_external_identities" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE INDEX "conversation_batches_tenant_conv_status_idx" ON "conversation_batches" USING btree ("tenant_id","conversation_id","status");--> statement-breakpoint
CREATE INDEX "conversations_tenant_last_msg_idx" ON "conversations" USING btree ("tenant_id","last_message_at","id");--> statement-breakpoint
CREATE INDEX "conversations_tenant_conn_idx" ON "conversations" USING btree ("tenant_id","connection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_conn_provider_msg_key" ON "messages" USING btree ("connection_id","provider_message_id") WHERE "messages"."provider_message_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "messages_tenant_conv_occurred_idx" ON "messages" USING btree ("tenant_id","conversation_id","occurred_at","id");--> statement-breakpoint
CREATE INDEX "messages_conv_unbatched_idx" ON "messages" USING btree ("tenant_id","conversation_id","occurred_at") WHERE "messages"."eligible_for_ai" = true AND "messages"."batch_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "outbound_dispatches_conn_provider_msg_key" ON "outbound_dispatches" USING btree ("connection_id","provider_message_id") WHERE "outbound_dispatches"."provider_message_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "outbound_dispatches_idempotency_key" ON "outbound_dispatches" USING btree ("tenant_id","conversation_id","idempotency_key") WHERE "outbound_dispatches"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "outbound_dispatches_tenant_conv_idx" ON "outbound_dispatches" USING btree ("tenant_id","conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "outbound_dispatches_status_idx" ON "outbound_dispatches" USING btree ("tenant_id","dispatch_status","updated_at");