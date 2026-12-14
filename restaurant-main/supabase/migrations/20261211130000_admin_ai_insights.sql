CREATE FUNCTION public.begin_admin_insight(p_days integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501'; END IF;
  IF p_days IS NULL OR p_days NOT BETWEEN 7 AND 90 THEN RAISE EXCEPTION 'Invalid period'; END IF;
  PERFORM private_security.consume_request_budget('ai_edge',auth.uid()::text,5);
  INSERT INTO public.admin_audit_logs(admin_id,action,details)
  VALUES(auth.uid(),'ai_insight_requested',jsonb_build_object('days',p_days));
END;
$$;

CREATE FUNCTION public.get_admin_insight_data(p_days integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501'; END IF;
  IF p_days IS NULL OR p_days NOT BETWEEN 7 AND 90 THEN RAISE EXCEPTION 'Invalid period'; END IF;

  RETURN (
    WITH period AS (
      SELECT now() AS ends_at,now()-make_interval(days=>p_days) AS starts_at
    ), orders AS (
      SELECT o.id,o.created_at
      FROM public.orders AS o CROSS JOIN period
      WHERE o.status<>'cancelled' AND o.payment_status='paid' AND o.created_at>=period.starts_at
    ), items AS (
      SELECT i.name,sum(i.quantity) AS quantity FROM public.order_items AS i
      JOIN orders AS o ON o.id=i.order_id GROUP BY i.name ORDER BY quantity DESC,i.name LIMIT 5
    ), hours AS (
      SELECT extract(hour FROM created_at AT TIME ZONE 'Asia/Kolkata') AS hour,count(*) AS orders
      FROM orders GROUP BY 1 ORDER BY orders DESC,hour LIMIT 3
    ), buckets AS (
      SELECT (created_at AT TIME ZONE 'Asia/Kolkata')::date AS day,count(*) AS orders
      FROM orders GROUP BY 1 ORDER BY day
    ), reviews AS (
      SELECT count(*) AS count,round(avg(rating),2) AS average,
        count(*) FILTER(WHERE severe) AS severe,count(*) FILTER(WHERE dish='Complaint') AS complaints
      FROM public.reviews CROSS JOIN period WHERE NOT is_demo AND created_at>=period.starts_at
    )
    SELECT jsonb_build_object(
      'starts_at',period.starts_at,'ends_at',period.ends_at,
      'orders',(SELECT count(*) FROM orders),
      'items',coalesce((SELECT jsonb_agg(to_jsonb(items)) FROM items),'[]'),
      'hours',coalesce((SELECT jsonb_agg(to_jsonb(hours)) FROM hours),'[]'),
      'series',coalesce((SELECT jsonb_agg(to_jsonb(buckets)) FROM buckets),'[]'),
      'feedback',(SELECT to_jsonb(reviews) FROM reviews)
    ) FROM period
  );
END;
$$;

CREATE FUNCTION public.record_admin_recommendation(p_recommendation text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501'; END IF;
  IF p_recommendation IS NULL OR p_recommendation NOT IN ('staff_peak','prep_popular','review_feedback','collect_more') THEN
    RAISE EXCEPTION 'Invalid recommendation';
  END IF;
  INSERT INTO private_security.notification_outbox(kind,event_key)
  VALUES('ai_recommendation',((now() AT TIME ZONE 'Asia/Kolkata')::date)::text || ':' || p_recommendation)
  ON CONFLICT DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.begin_admin_insight(integer),public.get_admin_insight_data(integer),
  public.record_admin_recommendation(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.begin_admin_insight(integer),public.get_admin_insight_data(integer),
  public.record_admin_recommendation(text) TO authenticated;

-- Keep the existing chart and expense workflow while removing the legacy
-- fallback recipient from its response.
CREATE OR REPLACE FUNCTION public.get_admin_ai_analytics(p_days integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501'; END IF;
  PERFORM private_security.consume_request_budget('ai',auth.uid()::text,10);
  RETURN public.get_admin_ai_analytics_internal(p_days)
    || jsonb_build_object('whatsapp_number',(SELECT whatsapp_number FROM public.admin_report_settings WHERE id=1));
END;
$$;
