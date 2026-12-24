CREATE TABLE "ioa_quota" (
	"app_id" text NOT NULL,
	"environment" text NOT NULL,
	"user_id" text NOT NULL,
	"per_minute" integer,
	"version" integer NOT NULL,
	CONSTRAINT "ioa_quota_app_id_environment_pk" PRIMARY KEY("app_id","environment"),
	CONSTRAINT "ioa_quota_env" CHECK ("ioa_quota"."environment" in ('test','production')),
	CONSTRAINT "ioa_quota_limit" CHECK ("ioa_quota"."per_minute" between 1 and 600),
	CONSTRAINT "ioa_quota_version" CHECK ("ioa_quota"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "ioa_report" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"revision_id" text NOT NULL,
	"category" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ioa_report_category" CHECK ("ioa_report"."category" in ('data','deception','spam','impersonation')),
	CONSTRAINT "ioa_report_state" CHECK ("ioa_report"."status" in ('pending','investigating','paused','dismissed'))
);
--> statement-breakpoint
ALTER TABLE "ioa_quota" ADD CONSTRAINT "ioa_quota_app_id_ioa_app_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."ioa_app"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_quota" ADD CONSTRAINT "ioa_quota_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_report" ADD CONSTRAINT "ioa_report_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_report" ADD CONSTRAINT "ioa_report_revision_id_ioa_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."ioa_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ioa_report_open" ON "ioa_report" USING btree ("user_id","revision_id") WHERE "ioa_report"."status" in ('pending','investigating');--> statement-breakpoint
CREATE INDEX "ioa_report_inbox" ON "ioa_report" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "ioa_report_author" ON "ioa_report" USING btree ("user_id","created_at");