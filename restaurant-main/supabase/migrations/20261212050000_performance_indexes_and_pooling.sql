-- Performance indexes for 50+ concurrent users on hot query paths

CREATE INDEX IF NOT EXISTS idx_checkins_table_payment
  ON public.checkins (table_id, payment_status);

CREATE INDEX IF NOT EXISTS idx_checkins_created_at_desc
  ON public.checkins (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_created_at_payment
  ON public.orders (created_at DESC, payment_status);

CREATE INDEX IF NOT EXISTS idx_orders_table_created_at
  ON public.orders (table_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_geofence_scan_logs_created_at
  ON public.geofence_scan_logs (created_at DESC);
