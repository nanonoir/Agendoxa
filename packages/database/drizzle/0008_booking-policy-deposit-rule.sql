LOCK TABLE "booking_policies" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
DECLARE
  invalid_policy_id uuid;
BEGIN
  SELECT "id" INTO invalid_policy_id
  FROM "booking_policies"
  WHERE (CASE "deposit_mode"
    WHEN 'DISABLED' THEN "deposit_value" IS NULL
    WHEN 'FIXED' THEN "deposit_value" IS NOT NULL AND "deposit_value" > 0 AND "deposit_value" < 'Infinity'::numeric
    WHEN 'PERCENTAGE' THEN "deposit_value" IS NOT NULL AND "deposit_value" > 0 AND "deposit_value" <= 100
    ELSE "deposit_mode" IS NULL AND "deposit_value" IS NULL
  END) IS NOT TRUE
  ORDER BY "id"
  LIMIT 1;

  IF invalid_policy_id IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      TABLE = 'booking_policies',
      CONSTRAINT = 'booking_policies_deposit_rule',
      MESSAGE = 'Existing booking policies have an invalid deposit mode/value pair.',
      DETAIL = format('First invalid booking policy id: %s.', invalid_policy_id),
      HINT = 'Correct the deposit mode and value according to the intended policy, then rerun the migration.';
  END IF;
END;
$$;--> statement-breakpoint
ALTER TABLE "booking_policies"
  DROP CONSTRAINT "booking_policies_percentage_range",
  DROP CONSTRAINT "booking_policies_nonnegative_values",
  ADD CONSTRAINT "booking_policies_deposit_rule" CHECK (CASE "booking_policies"."deposit_mode"
    WHEN 'DISABLED' THEN "booking_policies"."deposit_value" IS NULL
    WHEN 'FIXED' THEN "booking_policies"."deposit_value" IS NOT NULL AND "booking_policies"."deposit_value" > 0 AND "booking_policies"."deposit_value" < 'Infinity'::numeric
    WHEN 'PERCENTAGE' THEN "booking_policies"."deposit_value" IS NOT NULL AND "booking_policies"."deposit_value" > 0 AND "booking_policies"."deposit_value" <= 100
    ELSE "booking_policies"."deposit_mode" IS NULL AND "booking_policies"."deposit_value" IS NULL
  END),
  ADD CONSTRAINT "booking_policies_nonnegative_values" CHECK (
    ("booking_policies"."notice" IS NULL OR "booking_policies"."notice" >= 0)
    AND ("booking_policies"."booking_lead" IS NULL OR "booking_policies"."booking_lead" >= 0)
    AND ("booking_policies"."reminder_lead" IS NULL OR "booking_policies"."reminder_lead" >= 0)
    AND ("booking_policies"."reschedule_limit" IS NULL OR "booking_policies"."reschedule_limit" >= 0)
    AND ("booking_policies"."future_booking_limit" IS NULL OR "booking_policies"."future_booking_limit" > 0)
  );
