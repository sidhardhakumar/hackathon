CREATE INDEX IF NOT EXISTS orders_created_desc_idx ON public.orders(created_at DESC);
CREATE INDEX IF NOT EXISTS bill_payments_created_idx ON public.bill_payments(created_at DESC);
CREATE INDEX IF NOT EXISTS reviews_created_desc_idx ON public.reviews(created_at DESC);

CREATE FUNCTION public.get_admin_dashboard()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501'; END IF;
  RETURN (
    WITH clock AS (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS day),
      collections AS (
        SELECT p.order_id,(p.amount_paise-p.refunded_paise)::numeric / 100 AS net,
          CASE WHEN p.source='historical' THEN (
            SELECT min(t.created_at) FROM public.payment_transactions AS t WHERE t.order_id=p.order_id
          ) ELSE p.created_at END AT TIME ZONE 'Asia/Kolkata' AS local_time
        FROM public.bill_payments AS p
      ),
      recent_orders AS (
        SELECT o.* FROM public.orders AS o ORDER BY o.created_at DESC LIMIT 100
      ),
      dishes AS (
        SELECT i.name,sum(i.quantity) AS count,sum(i.quantity*i.price) AS revenue,
          coalesce(max(m.gradient),'from-amber-400 to-orange-500') AS gradient
        FROM public.order_items AS i JOIN public.orders AS o ON o.id=i.order_id
        LEFT JOIN public.menu_items AS m ON m.id=i.menu_item_id
        WHERE o.status<>'cancelled' AND o.payment_status='paid'
        GROUP BY i.name ORDER BY count DESC,i.name
      ),
      hours AS (
        SELECT extract(hour FROM o.created_at AT TIME ZONE 'Asia/Kolkata')::integer AS hour,
          count(*) AS count,sum(CASE WHEN o.payment_status='paid' THEN o.grand_total ELSE 0 END) AS revenue
        FROM public.orders AS o WHERE o.status<>'cancelled'
        GROUP BY 1 ORDER BY 1
      ),
      days AS (
        SELECT (clock.day-i)::date AS day,coalesce(sum(c.net),0) AS value,count(DISTINCT c.order_id) AS orders
        FROM clock CROSS JOIN generate_series(0,13) AS i
        LEFT JOIN collections AS c ON c.local_time::date=(clock.day-i)
        GROUP BY 1 ORDER BY 1
      ),
      weekdays AS (
        SELECT i AS dow,coalesce(sum(c.net),0) AS revenue,count(DISTINCT c.order_id) AS orders
        FROM generate_series(0,6) AS i
        LEFT JOIN collections AS c ON extract(dow FROM c.local_time)=i
        GROUP BY 1 ORDER BY 1
      )
    SELECT jsonb_build_object(
      'orders',coalesce((SELECT jsonb_agg((to_jsonb(o)-'access_token_hash') || jsonb_build_object(
        'order_items',coalesce((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id)
          FROM public.order_items AS i WHERE i.order_id=o.id),'[]')) ORDER BY o.created_at DESC)
        FROM recent_orders AS o),'[]'),
      'tables',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM public.tables AS t),'[]'),
      'total_orders',(SELECT count(*) FROM public.orders),
      'paid_orders',(SELECT count(*) FROM public.orders WHERE payment_status='paid'),
      'average_paid_bill',coalesce((SELECT avg(grand_total) FROM public.orders WHERE payment_status='paid'),0),
      'pending_orders',(SELECT count(*) FROM public.orders WHERE status<>'cancelled' AND completed_at IS NULL),
      'completed_orders',(SELECT count(*) FROM public.orders WHERE completed_at IS NOT NULL),
      'pending_payments',(SELECT count(*) FROM public.orders WHERE status<>'cancelled' AND payment_status IN ('pending','partially_paid')),
      'total_collections',coalesce((SELECT sum(net) FROM collections),0),
      'today_collections',coalesce((SELECT sum(net) FROM collections CROSS JOIN clock WHERE local_time::date=clock.day),0),
      'monthly_collections',coalesce((SELECT sum(net) FROM collections CROSS JOIN clock
        WHERE date_trunc('month',local_time)=date_trunc('month',clock.day::timestamp)),0),
      'feedback_count',(SELECT count(*) FROM public.reviews WHERE NOT is_demo),
      'complaint_count',(SELECT count(*) FROM public.reviews WHERE NOT is_demo AND dish='Complaint'),
      'total_items_sold',coalesce((SELECT sum(count) FROM dishes),0),
      'popular_items',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.count DESC,d.name)
        FROM (SELECT * FROM dishes LIMIT 10) AS d),'[]'),
      'peak_hours',coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.hour) FROM hours AS h),'[]'),
      'daily',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.day) FROM days AS d),'[]'),
      'weekdays',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.dow) FROM weekdays AS d),'[]')
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_admin_dashboard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_dashboard() TO authenticated;
