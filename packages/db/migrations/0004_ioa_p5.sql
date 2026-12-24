CREATE TABLE "ioa_service_pulse" (
	"name" text PRIMARY KEY NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ioa_pulse_worker" CHECK ("ioa_service_pulse"."name" = 'worker')
);
--> statement-breakpoint
CREATE TABLE "ioa_staff_role" (
	"user_id" text PRIMARY KEY NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ioa_staff_role_check" CHECK ("ioa_staff_role"."role" in ('reviewer','ops','auditor'))
);
--> statement-breakpoint
ALTER TABLE "ioa_revision" ADD COLUMN "credential_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ioa_staff_role" ADD CONSTRAINT "ioa_staff_role_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;