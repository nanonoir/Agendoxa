-- Reference data (IAM-05, D1A): `tenant.manage` has one real consumer, the
-- private business profile update (`PATCH /tenants/{tenantId}`). It is
-- delegable: ADMIN holds it implicitly, any other role only by an explicit
-- grant. Re-runnable and never overwrites a row an operator already edited.
INSERT INTO "permissions" ("key", "description", "is_delegable") VALUES
	('tenant.manage', 'Update the name and branding of the business profile', true)
ON CONFLICT ("key") DO NOTHING;
