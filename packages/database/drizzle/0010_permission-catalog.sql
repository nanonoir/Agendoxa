-- Reference data (IAM-02, D1A): only the keys that a real consumer checks.
-- Other keys of API-DM-08 stay proposals. Re-runnable and never overwrites a
-- row an operator already edited.
INSERT INTO "permissions" ("key", "description", "is_delegable") VALUES
	('schedule.view', 'Read the agenda, catalog and availability of the business', true),
	('catalog.manage', 'Create and update services, resources and their links', true),
	('bookings.create', 'Create CRM bookings and remainder walk-ins', true)
ON CONFLICT ("key") DO NOTHING;
