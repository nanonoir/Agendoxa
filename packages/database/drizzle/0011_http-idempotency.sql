CREATE TABLE "http_idempotency_records" (
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"response_status" integer NOT NULL,
	"response_body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "http_idempotency_records_pkey" PRIMARY KEY("tenant_id","user_id","operation","key"),
	CONSTRAINT "http_idempotency_records_key_format" CHECK ("http_idempotency_records"."key" ~ '^[A-Za-z0-9_-]{16,128}$'),
	CONSTRAINT "http_idempotency_records_fingerprint_format" CHECK ("http_idempotency_records"."fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "http_idempotency_records_status_final" CHECK ("http_idempotency_records"."response_status" BETWEEN 200 AND 499 AND "http_idempotency_records"."response_status" <> 408)
);
--> statement-breakpoint
ALTER TABLE "http_idempotency_records" ADD CONSTRAINT "http_idempotency_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "http_idempotency_records" ADD CONSTRAINT "http_idempotency_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "http_idempotency_records_expires_at_idx" ON "http_idempotency_records" USING btree ("expires_at");