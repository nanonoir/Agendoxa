-- Messaging keys already checked by the Messaging module (MSG-04/07), so a
-- custom role can be granted them (functional pilot SPEC-01/02, D15).
-- The tenant-wide AI switch is delegable (approved by Nahuel, 2026-12-14, so an
-- evaluator can control the agent); it remains subject to the production
-- provider gates. The connection lifecycle (create, update, pause, resume,
-- retire, QR, webhook secret, per-connection controls) stays Admin-only.
INSERT INTO "permissions" ("key", "description", "is_delegable") VALUES
	('messaging.connections.read', 'Read the WhatsApp connections of the business', true),
	('messaging.conversations.read', 'Read conversations and their history', true),
	('messaging.conversations.reply', 'Send manual replies from the CRM', true),
	('messaging.conversations.handoff', 'Take over and hand back conversations', true),
	('messaging.connections.manage', 'Create, pause, resume, retire and link WhatsApp connections', false),
	('messaging.ai.manage', 'Turn the business''s conversational agent on or off', true)
ON CONFLICT ("key") DO NOTHING;
