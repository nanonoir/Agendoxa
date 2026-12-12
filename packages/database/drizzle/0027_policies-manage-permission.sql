INSERT INTO "permissions" ("key", "description", "is_delegable")
VALUES ('policies.manage', 'Manage booking policies and resource assignment', true)
ON CONFLICT ("key") DO NOTHING;
