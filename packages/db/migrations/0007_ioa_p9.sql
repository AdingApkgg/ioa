ALTER TABLE "ioa_usage_hourly" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "ioa_usage_active" ON "ioa_usage_hourly" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from ioa_revision r join ioa_app a on a.id = r.app_id
        where r.client_id = ioa_usage_hourly.client_id and r.status = 'active' and not a.paused));