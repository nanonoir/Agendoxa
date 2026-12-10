CREATE TYPE "public"."audit_actor_kind" AS ENUM('MEMBER', 'CUSTOMER', 'SYSTEM', 'OPERATOR');--> statement-breakpoint
CREATE TYPE "public"."audit_channel" AS ENUM('WHATSAPP', 'CRM', 'SYSTEM');--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor_kind" "audit_actor_kind" NOT NULL,
	"actor_membership_id" uuid,
	"operator_id" text,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"channel" "audit_channel",
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_events_action_format" CHECK ("audit_events"."action" ~ '^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,3}$'),
	CONSTRAINT "audit_events_target_type_format" CHECK ("audit_events"."target_type" ~ '^[A-Z][A-Z_]{1,39}$'),
	CONSTRAINT "audit_events_operator_format" CHECK ("audit_events"."operator_id" IS NULL OR "audit_events"."operator_id" ~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$'),
	CONSTRAINT "audit_events_actor_attribution" CHECK (("audit_events"."actor_kind" = 'MEMBER' AND "audit_events"."actor_membership_id" IS NOT NULL AND "audit_events"."operator_id" IS NULL)
        OR ("audit_events"."actor_kind" = 'OPERATOR' AND "audit_events"."actor_membership_id" IS NULL AND "audit_events"."operator_id" IS NOT NULL)
        OR ("audit_events"."actor_kind" IN ('CUSTOMER', 'SYSTEM') AND "audit_events"."actor_membership_id" IS NULL AND "audit_events"."operator_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "instance_audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action" text NOT NULL,
	"operator_id" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instance_audit_events_action_format" CHECK ("instance_audit_events"."action" ~ '^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,3}$'),
	CONSTRAINT "instance_audit_events_operator_format" CHECK ("instance_audit_events"."operator_id" ~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$'),
	CONSTRAINT "instance_audit_events_target_type_format" CHECK ("instance_audit_events"."target_type" ~ '^[A-Z][A-Z_]{1,39}$')
);
--> statement-breakpoint
CREATE TABLE "login_security_incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"episode_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "login_security_incidents_episode_id_unique" UNIQUE("episode_id"),
	CONSTRAINT "login_security_incidents_episode_format" CHECK ("login_security_incidents"."episode_id" ~ '^[0-9a-f]{32}$')
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_same_tenant_fk" FOREIGN KEY ("tenant_id","actor_membership_id") REFERENCES "public"."tenant_memberships"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_security_incidents" ADD CONSTRAINT "login_security_incidents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_tenant_occurred_idx" ON "audit_events" USING btree ("tenant_id","occurred_at");--> statement-breakpoint
CREATE INDEX "instance_audit_events_occurred_idx" ON "instance_audit_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "login_security_incidents_user_idx" ON "login_security_incidents" USING btree ("user_id","occurred_at");
--> statement-breakpoint
CREATE FUNCTION public.reject_audit_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Audit records are append-only'
    USING ERRCODE = '23514', CONSTRAINT = 'audit_append_only';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "audit_events_append_only"
BEFORE UPDATE OR DELETE ON public.audit_events
FOR EACH ROW EXECUTE FUNCTION public.reject_audit_mutation();
--> statement-breakpoint
CREATE TRIGGER "audit_events_no_truncate"
BEFORE TRUNCATE ON public.audit_events
FOR EACH STATEMENT EXECUTE FUNCTION public.reject_audit_mutation();
--> statement-breakpoint
CREATE TRIGGER "instance_audit_events_append_only"
BEFORE UPDATE OR DELETE ON public.instance_audit_events
FOR EACH ROW EXECUTE FUNCTION public.reject_audit_mutation();
--> statement-breakpoint
CREATE TRIGGER "instance_audit_events_no_truncate"
BEFORE TRUNCATE ON public.instance_audit_events
FOR EACH STATEMENT EXECUTE FUNCTION public.reject_audit_mutation();