CREATE TABLE "ioa_email_address" (
	"email" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"recovery" boolean DEFAULT false NOT NULL,
	"notifications" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ioa_email_normalized" CHECK ("ioa_email_address"."email" = lower("ioa_email_address"."email") and "ioa_email_address"."email" <> '' and "ioa_email_address"."email" !~ '[[:space:]]'),
	CONSTRAINT "ioa_email_secondary_only" CHECK (not "ioa_email_address"."is_primary" or (not "ioa_email_address"."recovery" and not "ioa_email_address"."notifications"))
);
--> statement-breakpoint
ALTER TABLE "ioa_email_address" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ioa_email_address" ADD CONSTRAINT "ioa_email_address_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ioa_email_owner" ON "ioa_email_address" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ioa_email_primary" ON "ioa_email_address" USING btree ("user_id") WHERE "ioa_email_address"."is_primary";--> statement-breakpoint
CREATE UNIQUE INDEX "ioa_email_recovery" ON "ioa_email_address" USING btree ("user_id") WHERE "ioa_email_address"."recovery";--> statement-breakpoint
CREATE UNIQUE INDEX "ioa_email_notifications" ON "ioa_email_address" USING btree ("user_id") WHERE "ioa_email_address"."notifications";--> statement-breakpoint
CREATE POLICY "ioa_email_read" ON "ioa_email_address" AS PERMISSIVE FOR SELECT TO public USING (true);--> statement-breakpoint
CREATE POLICY "ioa_email_add" ON "ioa_email_address" AS PERMISSIVE FOR INSERT TO public WITH CHECK (not is_primary);--> statement-breakpoint
CREATE POLICY "ioa_email_update" ON "ioa_email_address" AS PERMISSIVE FOR UPDATE TO public USING (not is_primary) WITH CHECK (not is_primary);--> statement-breakpoint
CREATE POLICY "ioa_email_remove" ON "ioa_email_address" AS PERMISSIVE FOR DELETE TO public USING (not is_primary);--> statement-breakpoint

-- 兼容旧版注册、换绑与注销。仅触发器可维护主邮箱，worker 无需直接读写地址表。
CREATE FUNCTION public.ioa_sync_email_address() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'ioa_hold' THEN
    DELETE FROM public.ioa_email_address WHERE user_id = NEW.user_id;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM public.ioa_email_address WHERE user_id = NEW.id AND is_primary;
  END IF;
  INSERT INTO public.ioa_email_address (email, user_id, is_primary)
    VALUES (lower(btrim(NEW.email)), NEW.id, true);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ioa_sync_email_address() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER ioa_sync_primary_email AFTER INSERT OR UPDATE OF email ON public."user"
  FOR EACH ROW EXECUTE FUNCTION public.ioa_sync_email_address();--> statement-breakpoint
CREATE TRIGGER ioa_erase_emails AFTER UPDATE OF kind ON public.ioa_hold
  FOR EACH ROW WHEN (NEW.kind = 'erased') EXECUTE FUNCTION public.ioa_sync_email_address();--> statement-breakpoint

-- 在同一迁移事务里先装触发器再回填。规范化后若有冲突，整次迁移回滚。
INSERT INTO public.ioa_email_address (email, user_id, is_primary, created_at)
  SELECT lower(btrim(u.email)), u.id, true, u.created_at AT TIME ZONE 'UTC'
  FROM public."user" u
  WHERE NOT EXISTS (SELECT FROM public.ioa_hold h WHERE h.user_id = u.id AND h.kind = 'erased');
