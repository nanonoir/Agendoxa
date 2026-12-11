-- Reference permissions for the private CRM booking commands (CON-02).
-- Admin exceptions have a separate role check.
INSERT INTO "permissions" ("key", "description", "is_delegable") VALUES
	('bookings.cancel', 'Cancel bookings from the CRM', true),
	('bookings.reschedule', 'Reschedule bookings from the CRM', true),
	('bookings.record_outcome', 'Record booking completion or no-show', true),
	('bookings.correct_outcome', 'Correct a recorded booking outcome', true)
ON CONFLICT ("key") DO NOTHING;
