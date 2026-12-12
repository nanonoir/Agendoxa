INSERT INTO "permissions" ("key", "description", "is_delegable")
VALUES ('availability.manage', 'Manage calendars, weekly hours, blocks and openings', true)
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
-- Cover tenants onboarded after the first backfill in 0007.
INSERT INTO "availability_calendars" ("tenant_id", "scope")
SELECT "id", 'TENANT' FROM "tenants"
ON CONFLICT ("tenant_id") WHERE "scope" = 'TENANT' DO NOTHING;
