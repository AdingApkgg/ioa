CREATE TABLE "ioa_app" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ioa_developer" (
	"user_id" text PRIMARY KEY NOT NULL,
	"publisher" text NOT NULL,
	"contact" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"submission" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ioa_event" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"target" text NOT NULL,
	"action" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ioa_revision" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"environment" text NOT NULL,
	"kind" text NOT NULL,
	"callback" text NOT NULL,
	"homepage" text NOT NULL,
	"privacy" text NOT NULL,
	"purpose" text NOT NULL,
	"scopes" text[] NOT NULL,
	"digest" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"reason" text,
	"client_id" text,
	"envelope" text,
	"secret_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ioa_revision_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE "ioa_tester" (
	"app_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ioa_tester_app_id_user_id_pk" PRIMARY KEY("app_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "ioa_app" ADD CONSTRAINT "ioa_app_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_developer" ADD CONSTRAINT "ioa_developer_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_event" ADD CONSTRAINT "ioa_event_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_revision" ADD CONSTRAINT "ioa_revision_app_id_ioa_app_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."ioa_app"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_revision" ADD CONSTRAINT "ioa_revision_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_tester" ADD CONSTRAINT "ioa_tester_app_id_ioa_app_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."ioa_app"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_tester" ADD CONSTRAINT "ioa_tester_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ioa_owner_idx" ON "ioa_app" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ioa_active_idx" ON "ioa_revision" USING btree ("app_id","environment") WHERE "ioa_revision"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "ioa_pending_idx" ON "ioa_revision" USING btree ("app_id","environment") WHERE "ioa_revision"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "ioa_queue_idx" ON "ioa_revision" USING btree ("status","created_at");