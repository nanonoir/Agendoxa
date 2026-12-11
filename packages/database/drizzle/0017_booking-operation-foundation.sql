ALTER TABLE "booking_operation_results" ADD COLUMN "admission_id" uuid;--> statement-breakpoint
ALTER TABLE "booking_operation_results" ADD COLUMN "pending_notice_booking_id" uuid;--> statement-breakpoint
ALTER TABLE "booking_operation_results" ADD COLUMN "pending_notice_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "booking_operation_results" ADD CONSTRAINT "booking_operations_pending_notice_booking_fk" FOREIGN KEY ("tenant_id","pending_notice_booking_id") REFERENCES "public"."bookings"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "booking_operations_pending_notice_order_idx" ON "booking_operation_results" USING btree ("tenant_id","pending_notice_confirmed_at","operation_id") WHERE "booking_operation_results"."pending_notice_confirmed_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "booking_operations_tenant_operation_idx" ON "booking_operation_results" USING btree ("tenant_id","operation_id");--> statement-breakpoint
ALTER TABLE "booking_operation_results" ADD CONSTRAINT "booking_operations_pending_notice_consistent" CHECK ((
        ("booking_operation_results"."pending_notice_confirmed_at" IS NULL AND "booking_operation_results"."pending_notice_booking_id" IS NULL)
        OR (
          "booking_operation_results"."pending_notice_confirmed_at" IS NOT NULL AND isfinite("booking_operation_results"."pending_notice_confirmed_at")
          AND "booking_operation_results"."pending_notice_booking_id" IS NOT NULL
          AND "booking_operation_results"."admission_id" IS NOT NULL AND "booking_operation_results"."state" = 'RECORDED'
          AND "booking_operation_results"."command" <> 'createHold' AND ("booking_operation_results"."result"->>'kind' = 'ok') IS TRUE
        )
      ));--> statement-breakpoint
ALTER TABLE "booking_operation_results" ADD CONSTRAINT "booking_operations_expired_admission_cleared" CHECK ("booking_operation_results"."state" <> 'EXPIRED' OR "booking_operation_results"."admission_id" IS NULL);