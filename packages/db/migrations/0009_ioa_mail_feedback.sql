CREATE TABLE "ioa_mail_feedback" (
	"route" text NOT NULL,
	"receipt" text NOT NULL,
	"recipient" text NOT NULL,
	"kind" text NOT NULL,
	"event_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ioa_mail_feedback_route_receipt_recipient_pk" PRIMARY KEY("route","receipt","recipient")
);
--> statement-breakpoint
CREATE TABLE "ioa_mail_suppression" (
	"recipient" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ioa_challenge" ADD COLUMN "mail_id" text;--> statement-breakpoint
ALTER TABLE "ioa_mail_attempt" ADD COLUMN "job_id" text;--> statement-breakpoint
ALTER TABLE "ioa_mail_attempt" ADD COLUMN "recipient" text;--> statement-breakpoint
ALTER TABLE "ioa_mail_attempt" ADD COLUMN "domain_group" text;--> statement-breakpoint
ALTER TABLE "ioa_mail_attempt" ADD COLUMN "transport" text;--> statement-breakpoint
ALTER TABLE "ioa_mail_attempt" ADD COLUMN "receipt" text;--> statement-breakpoint
ALTER TABLE "ioa_outbox" ADD COLUMN "verified_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "ioa_mail_attempt_match" ON "ioa_mail_attempt" USING btree ("route","recipient","receipt");