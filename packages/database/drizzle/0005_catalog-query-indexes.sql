CREATE INDEX "resources_tenant_active_preference_idx" ON "resources" USING btree ("tenant_id","is_active","preference_order");--> statement-breakpoint
CREATE INDEX "service_resources_tenant_service_idx" ON "service_resources" USING btree ("tenant_id","service_id");--> statement-breakpoint
CREATE INDEX "services_tenant_active_idx" ON "services" USING btree ("tenant_id","is_active");