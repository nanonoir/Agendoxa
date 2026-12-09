DROP INDEX "availability_calendars_resource_scope_key";--> statement-breakpoint
ALTER TABLE "availability_calendars" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "availability_exceptions" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "availability_exceptions" ADD COLUMN "removed_by_membership_id" uuid;--> statement-breakpoint
ALTER TABLE "availability_exceptions" ADD CONSTRAINT "availability_exceptions_remover_same_tenant_fk" FOREIGN KEY ("tenant_id","removed_by_membership_id") REFERENCES "public"."tenant_memberships"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "availability_calendars_resource_scope_key" ON "availability_calendars" USING btree ("tenant_id","resource_id") WHERE "availability_calendars"."scope" = 'RESOURCE' AND "availability_calendars"."archived_at" IS NULL;--> statement-breakpoint
ALTER TABLE "availability_calendars" ADD CONSTRAINT "availability_calendars_archive_resource_only" CHECK ("availability_calendars"."scope" = 'RESOURCE' OR "availability_calendars"."archived_at" IS NULL);--> statement-breakpoint
ALTER TABLE "availability_exceptions" ADD CONSTRAINT "availability_exceptions_removal_attribution" CHECK (("availability_exceptions"."removed_at" IS NULL) = ("availability_exceptions"."removed_by_membership_id" IS NULL));--> statement-breakpoint
INSERT INTO "availability_calendars" ("tenant_id", "scope")
SELECT tenant."id", 'TENANT'
FROM "tenants" AS tenant
WHERE NOT EXISTS (
  SELECT 1
  FROM "availability_calendars" AS calendar
  WHERE calendar."tenant_id" = tenant."id" AND calendar."scope" = 'TENANT'
)
ON CONFLICT ("tenant_id") WHERE "scope" = 'TENANT' DO NOTHING;
