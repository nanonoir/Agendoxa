CREATE TABLE "user_sessions" (
	"token_digest" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"csrf_token" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "user_sessions_token_digest_format" CHECK ("user_sessions"."token_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "user_sessions_csrf_token_format" CHECK ("user_sessions"."csrf_token" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "user_sessions_expiry_after_issue" CHECK ("user_sessions"."expires_at" > "user_sessions"."issued_at")
);
--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_sessions_user_id_idx" ON "user_sessions" USING btree ("user_id");