CREATE TABLE "connection_reply_contacts" (
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_identity_id" uuid NOT NULL,
	"first_outbound_at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connection_reply_contacts_connection_id_external_identity_id_pk" PRIMARY KEY("connection_id","external_identity_id"),
	CONSTRAINT "connection_reply_contacts_source_valid" CHECK ("connection_reply_contacts"."source" IN ('ACCEPTED_SEND', 'NATIVE_REPLY', 'BACKFILL_ACCEPTED', 'BACKFILL_NATIVE'))
);
--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "restricted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "restricted_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "requires_relink" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "logged_out_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "restriction_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "pairing_generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "new_contacts_capped" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "warning_code" text;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "restriction_ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "slow_start_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_external_identities" ADD CONSTRAINT "channel_external_identities_tenant_conn_id_key" UNIQUE("tenant_id","connection_id","id");--> statement-breakpoint
ALTER TABLE "connection_reply_contacts" ADD CONSTRAINT "connection_reply_contacts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_reply_contacts" ADD CONSTRAINT "connection_reply_contacts_identity_same_conn_fk" FOREIGN KEY ("tenant_id","connection_id","external_identity_id") REFERENCES "public"."channel_external_identities"("tenant_id","connection_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connection_reply_contacts_tenant_conn_idx" ON "connection_reply_contacts" USING btree ("tenant_id","connection_id");--> statement-breakpoint
ALTER TABLE "channel_connections" ADD CONSTRAINT "channel_connections_restriction_consistent" CHECK (("channel_connections"."restricted_at" IS NOT NULL) = COALESCE("channel_connections"."last_error_code" = 'PROVIDER_RESTRICTED', false) AND ("channel_connections"."restricted_at" IS NOT NULL OR ("channel_connections"."restricted_until" IS NULL AND "channel_connections"."requires_relink" = false AND "channel_connections"."logged_out_at" IS NULL)) AND ("channel_connections"."requires_relink" = false OR "channel_connections"."logged_out_at" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "channel_connections" ADD CONSTRAINT "channel_connections_restriction_counters" CHECK ("channel_connections"."restriction_revision" >= 0 AND "channel_connections"."pairing_generation" >= 0 AND ("channel_connections"."warning_code" IS NULL OR "channel_connections"."warning_code" IN ('FIRST', 'SECOND')));--> statement-breakpoint
-- Backfill known contacts (BR-CH-12) only from trustworthy outbound evidence:
-- dispatches the provider accepted, and native replies confirmed as a human
-- from the phone. Inbound traffic, CRM membership and other connections never
-- make a contact "known". Missing history is not guessed.
INSERT INTO "connection_reply_contacts" ("tenant_id", "connection_id", "external_identity_id", "first_outbound_at", "source")
SELECT c."tenant_id", c."connection_id", c."external_identity_id", MIN(d."submitted_at"), 'BACKFILL_ACCEPTED'
FROM "outbound_dispatches" d
JOIN "conversations" c ON c."tenant_id" = d."tenant_id" AND c."id" = d."conversation_id"
WHERE d."dispatch_status" IN ('ACCEPTED', 'DELIVERED', 'READ') AND d."submitted_at" IS NOT NULL
GROUP BY c."tenant_id", c."connection_id", c."external_identity_id"
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "connection_reply_contacts" ("tenant_id", "connection_id", "external_identity_id", "first_outbound_at", "source")
SELECT c."tenant_id", c."connection_id", c."external_identity_id", MIN(m."occurred_at"), 'BACKFILL_NATIVE'
FROM "messages" m
JOIN "conversations" c ON c."tenant_id" = m."tenant_id" AND c."id" = m."conversation_id"
WHERE m."direction" = 'OUTBOUND' AND m."authorship_evidence" = 'provider_confirmed_native_human'
GROUP BY c."tenant_id", c."connection_id", c."external_identity_id"
ON CONFLICT DO NOTHING;
