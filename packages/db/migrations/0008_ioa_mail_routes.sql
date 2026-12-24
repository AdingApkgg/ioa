CREATE TABLE "ioa_mail_attempt" (
	"id" text PRIMARY KEY NOT NULL,
	"route" text NOT NULL,
	"outcome" text NOT NULL,
	"blocked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ioa_outbox" ADD COLUMN "retry_route" text;--> statement-breakpoint
CREATE INDEX "ioa_mail_attempt_time" ON "ioa_mail_attempt" USING btree ("route","created_at");