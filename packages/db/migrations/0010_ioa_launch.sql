CREATE TABLE "ioa_launch_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"hourly" integer DEFAULT 30 NOT NULL,
	"daily" integer DEFAULT 120 NOT NULL,
	"footer" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "ioa_launch_bounds" CHECK ("ioa_launch_policy"."id"='site' and "ioa_launch_policy"."hourly" between 1 and 200 and "ioa_launch_policy"."daily" between "ioa_launch_policy"."hourly" and 500)
);
