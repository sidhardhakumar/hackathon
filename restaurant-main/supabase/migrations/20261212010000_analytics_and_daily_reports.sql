-- Advanced Analytics, Historical Daily AI Reports & Voice Briefings (IST)

CREATE TABLE IF NOT EXISTS public.daily_ai_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_date date UNIQUE NOT NULL,
  summary_text text NOT NULL,
  voice_script text NOT NULL,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.daily_ai_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can read daily reports" ON public.daily_ai_reports;
CREATE POLICY "Admins can read daily reports"
  ON public.daily_ai_reports FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- Advanced analytics RPC with date range, table, and booking status filters
CREATE OR REPLACE FUNCTION public.get_advanced_analytics(
  p_range text DEFAULT 'month',
  p_table_id int DEFAULT NULL,
  p_booking_status text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_start timestamptz;
  v_prev_start timestamptz;
  v_now timestamptz := now();
  v_total_bookings int;
  v_approved_bookings int;
  v_pending_bookings int;
  v_rejected_bookings int;
  v_prev_bookings int;
  v_total_revenue numeric;
  v_prev_revenue numeric;
  v_paid_orders int;
  v_pending_payments int;
  v_failed_payments int;
  v_unique_customers int;
  v_occupied_seats int;
  v_available_tables int;
  v_trends jsonb;
  v_peak_hours jsonb;
  v_table_stats jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin access required' USING ERRCODE = '42501';
  END IF;

  IF p_range = 'day' THEN
    v_start := date_trunc('day', v_now AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata';
    v_prev_start := v_start - interval '1 day';
  ELSIF p_range = 'week' THEN
    v_start := v_now - interval '7 days';
    v_prev_start := v_now - interval '14 days';
  ELSIF p_range = 'year' THEN
    v_start := v_now - interval '365 days';
    v_prev_start := v_now - interval '730 days';
  ELSE
    v_start := v_now - interval '30 days';
    v_prev_start := v_now - interval '60 days';
  END IF;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE payment_status = 'approved'),
    COUNT(*) FILTER (WHERE payment_status = 'pending'),
    COUNT(*) FILTER (WHERE payment_status = 'rejected'),
    COUNT(DISTINCT mobile)
  INTO v_total_bookings, v_approved_bookings, v_pending_bookings, v_rejected_bookings, v_unique_customers
  FROM public.checkins
  WHERE checked_in_at >= v_start
    AND (p_table_id IS NULL OR table_id = p_table_id)
    AND (p_booking_status IS NULL OR p_booking_status = '' OR booking_status = p_booking_status);

  SELECT COUNT(*) INTO v_prev_bookings
  FROM public.checkins
  WHERE checked_in_at >= v_prev_start AND checked_in_at < v_start
    AND (p_table_id IS NULL OR table_id = p_table_id);

  SELECT
    COALESCE(SUM(total) FILTER (WHERE payment_status = 'paid'), 0),
    COUNT(*) FILTER (WHERE payment_status = 'paid'),
    COUNT(*) FILTER (WHERE payment_status = 'pending'),
    COUNT(*) FILTER (WHERE payment_status = 'failed')
  INTO v_total_revenue, v_paid_orders, v_pending_payments, v_failed_payments
  FROM public.orders
  WHERE created_at >= v_start
    AND (p_table_id IS NULL OR table_id = p_table_id);

  SELECT COALESCE(SUM(total) FILTER (WHERE payment_status = 'paid'), 0)
  INTO v_prev_revenue
  FROM public.orders
  WHERE created_at >= v_prev_start AND created_at < v_start
    AND (p_table_id IS NULL OR table_id = p_table_id);

  SELECT COALESCE(SUM(array_length(selected_seats, 1)), 0)
  INTO v_occupied_seats
  FROM public.checkins
  WHERE active = true AND payment_status IN ('approved', 'pending');

  SELECT COUNT(*) INTO v_available_tables
  FROM public.tables
  WHERE status = 'available';

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.day), '[]'::jsonb)
  INTO v_trends
  FROM (
    SELECT
      to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day,
      COALESCE(SUM(total) FILTER (WHERE payment_status = 'paid'), 0) AS revenue,
      COUNT(*) AS orders
    FROM public.orders
    WHERE created_at >= v_start
      AND (p_table_id IS NULL OR table_id = p_table_id)
    GROUP BY 1
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(h) ORDER BY h.hour), '[]'::jsonb)
  INTO v_peak_hours
  FROM (
    SELECT
      EXTRACT(HOUR FROM (created_at AT TIME ZONE 'Asia/Kolkata'))::int AS hour,
      COUNT(*) AS orders,
      COALESCE(SUM(total) FILTER (WHERE payment_status = 'paid'), 0) AS revenue
    FROM public.orders
    WHERE created_at >= v_start
      AND (p_table_id IS NULL OR table_id = p_table_id)
    GROUP BY 1
  ) h;

  SELECT COALESCE(jsonb_agg(row_to_json(ts) ORDER BY ts.table_id), '[]'::jsonb)
  INTO v_table_stats
  FROM (
    SELECT
      t.id AS table_id,
      t.seats AS total_seats,
      COUNT(c.id) AS bookings,
      COUNT(c.id) FILTER (WHERE c.booking_status = 'rejected') AS cancellations
    FROM public.tables t
    LEFT JOIN public.checkins c
      ON c.table_id = t.id AND c.checked_in_at >= v_start
    GROUP BY t.id, t.seats
  ) ts;

  RETURN jsonb_build_object(
    'total_bookings', v_total_bookings,
    'approved_bookings', v_approved_bookings,
    'pending_bookings', v_pending_bookings,
    'rejected_bookings', v_rejected_bookings,
    'prev_bookings', v_prev_bookings,
    'total_revenue', v_total_revenue,
    'prev_revenue', v_prev_revenue,
    'paid_orders', v_paid_orders,
    'pending_payments', v_pending_payments,
    'failed_payments', v_failed_payments,
    'unique_customers', v_unique_customers,
    'occupied_seats', v_occupied_seats,
    'available_tables', v_available_tables,
    'trends', v_trends,
    'peak_hours', v_peak_hours,
    'table_stats', v_table_stats
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_advanced_analytics(text, int, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_advanced_analytics(text, int, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_daily_ai_reports()
RETURNS SETOF public.daily_ai_reports
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin access required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT * FROM public.daily_ai_reports
  ORDER BY report_date DESC
  LIMIT 30;
END;
$$;

REVOKE ALL ON FUNCTION public.get_daily_ai_reports() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_daily_ai_reports() TO authenticated;
