-- Messaging keys already checked by the Messaging module (MSG-04/07), so a
-- custom role can be granted them (functional pilot SPEC-01/02, D15).
-- Connection lifecycle (create, pause, resume, retire, QR, webhook secret) and
-- the AI switches stay Admin-only: they are not delegable.
INSERT INTO "permissions" ("key", "description", "is_delegable") VALUES
	('messaging.connections.read', 'Read the WhatsApp connections of the business', true),
	('messaging.conversations.read', 'Read conversations and their history', true),
	('messaging.conversations.reply', 'Send manual replies from the CRM', true),
	('messaging.conversations.handoff', 'Take over and hand back conversations', true),
	('messaging.connections.manage', 'Create, pause, resume, retire and link WhatsApp connections', false),
	('messaging.ai.manage', 'Turn the conversational agent on or off', false)
ON CONFLICT ("key") DO NOTHING;
