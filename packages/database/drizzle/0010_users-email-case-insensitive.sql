-- Existing addresses that differ only by case are never merged or rewritten:
-- stop here instead, naming no address, and let the operator resolve them.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "users" GROUP BY lower("email" COLLATE "C") HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Existing user emails collide when compared case-insensitively; resolve them manually before applying this migration'
      USING ERRCODE = '23505';
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_key" ON "users" USING btree (lower("email" COLLATE "C"));
