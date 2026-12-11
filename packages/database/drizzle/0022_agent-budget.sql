CREATE TABLE "agent_budget_attempts" (
	"tenant_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"month" date NOT NULL,
	"price_version" text NOT NULL,
	"input_micro_usd_per_million" bigint NOT NULL,
	"output_micro_usd_per_million" bigint NOT NULL,
	"max_input_tokens" integer NOT NULL,
	"max_output_tokens" integer NOT NULL,
	"is_retry" boolean NOT NULL,
	"reserved_micro_usd" bigint NOT NULL,
	"state" text NOT NULL,
	"cost_micro_usd" bigint,
	"input_tokens" integer,
	"output_tokens" integer,
	CONSTRAINT "agent_budget_attempts_pk" PRIMARY KEY("tenant_id","attempt_id"),
	CONSTRAINT "agent_budget_attempts_state_valid" CHECK ("agent_budget_attempts"."state" IN ('reserved', 'unknown', 'settled')),
	CONSTRAINT "agent_budget_attempts_usage_matches_state" CHECK (num_nonnulls("agent_budget_attempts"."cost_micro_usd", "agent_budget_attempts"."input_tokens", "agent_budget_attempts"."output_tokens") = CASE WHEN "agent_budget_attempts"."state" = 'settled' THEN 3 ELSE 0 END)
);
--> statement-breakpoint
CREATE TABLE "agent_budget_months" (
	"tenant_id" uuid NOT NULL,
	"month" date NOT NULL,
	"reserved_micro_usd" bigint DEFAULT 0 NOT NULL,
	"settled_micro_usd" bigint DEFAULT 0 NOT NULL,
	"alerted_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"retries" integer DEFAULT 0 NOT NULL,
	"settled_attempts" integer DEFAULT 0 NOT NULL,
	"unknown_attempts" integer DEFAULT 0 NOT NULL,
	"rejected_attempts" integer DEFAULT 0 NOT NULL,
	"succeeded" integer DEFAULT 0 NOT NULL,
	"transient_failures" integer DEFAULT 0 NOT NULL,
	"invalid_outputs" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"latency_ms_total" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "agent_budget_months_pk" PRIMARY KEY("tenant_id","month"),
	CONSTRAINT "agent_budget_months_first_day" CHECK (EXTRACT(DAY FROM "agent_budget_months"."month") = 1),
	CONSTRAINT "agent_budget_months_amounts_nonnegative" CHECK ("agent_budget_months"."reserved_micro_usd" >= 0 AND "agent_budget_months"."settled_micro_usd" >= 0)
);
--> statement-breakpoint
ALTER TABLE "agent_budget_attempts" ADD CONSTRAINT "agent_budget_attempts_month_fk" FOREIGN KEY ("tenant_id","month") REFERENCES "public"."agent_budget_months"("tenant_id","month") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_budget_months" ADD CONSTRAINT "agent_budget_months_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;