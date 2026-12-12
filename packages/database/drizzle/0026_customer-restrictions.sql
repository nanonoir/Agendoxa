CREATE TYPE "public"."customer_restriction_kind" AS ENUM('BLOCKED', 'FULL_PREPAYMENT');--> statement-breakpoint
CREATE TABLE "customer_restrictions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" "customer_restriction_kind" NOT NULL,
	"reason" text NOT NULL,
	"applied_by_membership_id" uuid NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_to" timestamp with time zone,
	"removed_by_membership_id" uuid,
	"removal_reason" text,
	CONSTRAINT "customer_restrictions_reason" CHECK ("customer_restrictions"."reason" ~ '[^[:space:]]'),
	CONSTRAINT "customer_restrictions_closure" CHECK ((
        "customer_restrictions"."effective_to" IS NULL AND "customer_restrictions"."removed_by_membership_id" IS NULL AND "customer_restrictions"."removal_reason" IS NULL
      ) OR (
        "customer_restrictions"."effective_to" IS NOT NULL AND "customer_restrictions"."effective_to" >= "customer_restrictions"."effective_from"
        AND "customer_restrictions"."removed_by_membership_id" IS NOT NULL
        AND "customer_restrictions"."removal_reason" IS NOT NULL AND "customer_restrictions"."removal_reason" ~ '[^[:space:]]'
      ))
);
--> statement-breakpoint
ALTER TABLE "customer_restrictions" ADD CONSTRAINT "customer_restrictions_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_restrictions" ADD CONSTRAINT "customer_restrictions_applied_by_fk" FOREIGN KEY ("tenant_id","applied_by_membership_id") REFERENCES "public"."tenant_memberships"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_restrictions" ADD CONSTRAINT "customer_restrictions_removed_by_fk" FOREIGN KEY ("tenant_id","removed_by_membership_id") REFERENCES "public"."tenant_memberships"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_restrictions_active_key" ON "customer_restrictions" USING btree ("tenant_id","customer_id") WHERE "customer_restrictions"."effective_to" IS NULL;--> statement-breakpoint
CREATE INDEX "customer_restrictions_history_idx" ON "customer_restrictions" USING btree ("tenant_id","customer_id","effective_from" DESC NULLS LAST,"id" DESC NULLS LAST);
--> statement-breakpoint
INSERT INTO "permissions" ("key", "description", "is_delegable") VALUES
  ('customers.manage', 'Create and edit customers from the CRM', true),
  ('customers.restrict', 'Apply and remove customer restrictions', true)
ON CONFLICT ("key") DO NOTHING;
