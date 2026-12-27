ALTER TABLE "conversation_artifacts" ADD COLUMN "validity" jsonb;--> statement-breakpoint
ALTER TABLE "conversation_artifacts" ADD COLUMN "reply_purpose" text;--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD COLUMN "send_generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD COLUMN "not_before" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD COLUMN "reply_purpose" text;--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD COLUMN "validity_ref" jsonb;--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD COLUMN "generation_ms" integer;--> statement-breakpoint
ALTER TABLE "conversation_artifacts" ADD CONSTRAINT "conversation_artifacts_reply_purpose_valid" CHECK ("conversation_artifacts"."reply_purpose" IS NULL OR "conversation_artifacts"."reply_purpose" IN ('CONVERSATIONAL', 'OFFER', 'CONFIRMATION', 'RESULT'));--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD CONSTRAINT "outbound_dispatches_reply_purpose_valid" CHECK ("outbound_dispatches"."reply_purpose" IS NULL OR "outbound_dispatches"."reply_purpose" IN ('CONVERSATIONAL', 'OFFER', 'CONFIRMATION', 'RESULT', 'HANDOFF_CLOSING'));--> statement-breakpoint
ALTER TABLE "outbound_dispatches" ADD CONSTRAINT "outbound_dispatches_send_counters" CHECK ("outbound_dispatches"."send_generation" >= 0 AND ("outbound_dispatches"."generation_ms" IS NULL OR "outbound_dispatches"."generation_ms" >= 0));