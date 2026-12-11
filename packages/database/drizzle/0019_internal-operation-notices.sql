CREATE TYPE "public"."internal_notice_operation" AS ENUM('CREATE', 'CANCEL', 'RESCHEDULE');--> statement-breakpoint
CREATE TABLE "internal_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"operation" "internal_notice_operation" NOT NULL,
	"confirmed_at" timestamp (3) with time zone NOT NULL,
	"recorded_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "internal_notices_tenant_operation_key" UNIQUE("tenant_id","operation_id")
);
--> statement-breakpoint
ALTER TABLE "internal_notices" ADD CONSTRAINT "internal_notices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "internal_notices" ADD CONSTRAINT "internal_notices_booking_same_tenant_fk" FOREIGN KEY ("tenant_id","booking_id") REFERENCES "public"."bookings"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "internal_notices_tenant_confirmed_idx" ON "internal_notices" USING btree ("tenant_id","confirmed_at","id");