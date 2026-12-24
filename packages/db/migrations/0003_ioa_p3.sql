CREATE TABLE "device_code" (
	"id" text PRIMARY KEY NOT NULL,
	"device_code" text NOT NULL,
	"user_code" text NOT NULL,
	"user_id" text,
	"expires_at" timestamp NOT NULL,
	"status" text NOT NULL,
	"last_polled_at" timestamp,
	"polling_interval" integer,
	"client_id" text,
	"scope" text,
	"resources" text[],
	"oauth_client_id" text
);
--> statement-breakpoint
CREATE TABLE "ioa_collaborator" (
	"app_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ioa_collaborator_app_id_user_id_pk" PRIMARY KEY("app_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "ioa_delivery" (
	"id" text PRIMARY KEY NOT NULL,
	"subscription" text NOT NULL,
	"event" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"status" integer,
	"due" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ioa_external_link" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ioa_subscription" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"endpoint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ioa_subscription_app_id_unique" UNIQUE("app_id")
);
--> statement-breakpoint
CREATE TABLE "ioa_transfer" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"user_id" text NOT NULL,
	"previous_owner" text NOT NULL,
	"expires" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ioa_transfer_app_id_unique" UNIQUE("app_id")
);
--> statement-breakpoint
ALTER TABLE "ioa_collaborator" ADD CONSTRAINT "ioa_collaborator_app_id_ioa_app_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."ioa_app"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_collaborator" ADD CONSTRAINT "ioa_collaborator_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_delivery" ADD CONSTRAINT "ioa_delivery_subscription_ioa_subscription_id_fk" FOREIGN KEY ("subscription") REFERENCES "public"."ioa_subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_external_link" ADD CONSTRAINT "ioa_external_link_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_subscription" ADD CONSTRAINT "ioa_subscription_app_id_ioa_app_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."ioa_app"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_transfer" ADD CONSTRAINT "ioa_transfer_app_id_ioa_app_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."ioa_app"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_transfer" ADD CONSTRAINT "ioa_transfer_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ioa_transfer" ADD CONSTRAINT "ioa_transfer_previous_owner_user_id_fk" FOREIGN KEY ("previous_owner") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deviceCode_deviceCode_uidx" ON "device_code" USING btree ("device_code");--> statement-breakpoint
CREATE UNIQUE INDEX "deviceCode_userCode_uidx" ON "device_code" USING btree ("user_code");--> statement-breakpoint
CREATE INDEX "ioa_delivery_due" ON "ioa_delivery" USING btree ("state","due");--> statement-breakpoint
CREATE UNIQUE INDEX "ioa_external_identity" ON "ioa_external_link" USING btree ("issuer","subject");--> statement-breakpoint
CREATE UNIQUE INDEX "ioa_external_owner" ON "ioa_external_link" USING btree ("issuer","user_id");