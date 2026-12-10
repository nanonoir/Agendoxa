CREATE TYPE "public"."booking_operation_command" AS ENUM('createHold', 'confirmHoldWithoutDeposit', 'cancelOwnBooking', 'rescheduleOwnBooking');--> statement-breakpoint
CREATE TYPE "public"."booking_operation_state" AS ENUM('RESERVED', 'RECORDED', 'EXPIRED');--> statement-breakpoint
CREATE TABLE "booking_operation_results" (
	"tenant_id" uuid NOT NULL,
	"requester_id" uuid NOT NULL,
	"command" "booking_operation_command" NOT NULL,
	"operation_id" uuid NOT NULL,
	"state" "booking_operation_state" DEFAULT 'RESERVED' NOT NULL,
	"input_fingerprint" text,
	"result" jsonb,
	"expires_at" timestamp with time zone,
	CONSTRAINT "booking_operation_results_tenant_id_requester_id_command_operation_id_pk" PRIMARY KEY("tenant_id","requester_id","command","operation_id"),
	CONSTRAINT "booking_operations_fingerprint_format" CHECK ("booking_operation_results"."input_fingerprint" IS NULL OR "booking_operation_results"."input_fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "booking_operations_state_consistent" CHECK ((
        ("booking_operation_results"."state" = 'RESERVED' AND "booking_operation_results"."input_fingerprint" IS NOT NULL AND "booking_operation_results"."result" IS NULL AND "booking_operation_results"."expires_at" IS NULL)
        OR ("booking_operation_results"."state" = 'RECORDED' AND "booking_operation_results"."input_fingerprint" IS NOT NULL AND "booking_operation_results"."result" IS NOT NULL AND jsonb_typeof("booking_operation_results"."result") = 'object' AND "booking_operation_results"."expires_at" IS NOT NULL AND isfinite("booking_operation_results"."expires_at"))
        OR ("booking_operation_results"."state" = 'EXPIRED' AND "booking_operation_results"."input_fingerprint" IS NULL AND "booking_operation_results"."result" IS NULL AND "booking_operation_results"."expires_at" IS NULL)
      ))
);
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "hold_release_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "booking_operation_results" ADD CONSTRAINT "booking_operations_requester_same_tenant_fk" FOREIGN KEY ("tenant_id","requester_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "booking_operations_due_results_idx" ON "booking_operation_results" USING btree ("tenant_id","expires_at") WHERE "booking_operation_results"."state" = 'RECORDED';--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_hold_release_due_valid" CHECK ("bookings"."hold_release_due_at" IS NULL OR ("bookings"."origin" = 'WHATSAPP' AND "bookings"."hold_expires_at" IS NOT NULL AND "bookings"."hold_release_due_at" >= "bookings"."hold_expires_at" AND isfinite("bookings"."hold_release_due_at")));