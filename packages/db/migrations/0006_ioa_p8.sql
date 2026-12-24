ALTER TABLE "ioa_app" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ioa_revision" ADD COLUMN "icon" text DEFAULT 'blocks' NOT NULL;--> statement-breakpoint
ALTER TABLE "ioa_app" ADD CONSTRAINT "ioa_archive_paused" CHECK ("ioa_app"."archived_at" is null or "ioa_app"."paused");--> statement-breakpoint
ALTER TABLE "ioa_revision" ADD CONSTRAINT "ioa_revision_icon" CHECK ("ioa_revision"."icon" in ('blocks','book','compass','music','cloud','orbit'));