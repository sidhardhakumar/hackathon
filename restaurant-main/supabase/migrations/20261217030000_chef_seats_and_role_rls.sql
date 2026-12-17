-- Chef Dashboard selected_seats + role-based RLS/RPC checks

CREATE OR REPLACE FUNCTION public.get_chef_kitchen_state(p_served_limit int DEFAULT 40)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_peak_limit int;
  v_active_count int;
  v_is_peak boolean;
  v_active_orders jsonb;
  v_served_orders jsonb;
  v_safe_limit int;
  v_is_admin boolean;
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  v_is_admin := is_admin();
  v_safe_limit := LEAST(GREATEST(COALESCE(p_served_limit, 40), 1), 200);

  SELECT COALESCE((SELECT peak_order_limit FROM kitchen_settings WHERE id = 1), 10)
  INTO v_peak_limit;

  SELECT count(*)::int INTO v_active_count
  FROM orders
  WHERE status IN ('received', 'preparing', 'ready');

  v_is_peak := v_active_count >= v_peak_limit;

  WITH active AS (
    SELECT
      o.id, o.table_id, o.customer_name, o.status,
      CASE WHEN v_is_admin THEN o.subtotal ELSE NULL END AS subtotal,
      CASE WHEN v_is_admin THEN o.gst ELSE NULL END AS gst,
      CASE WHEN v_is_admin THEN o.grand_total ELSE NULL END AS grand_total,
      o.special_instructions,
      CASE WHEN v_is_admin THEN o.payment_method ELSE NULL END AS payment_method,
      o.payment_status, o.invoice_number, o.item_count, o.queue_number,
      o.created_at, o.updated_at, o.completed_at,
      row_number() OVER (ORDER BY o.queue_number ASC)::int AS fifo_rank,
      COALESCE(
        (
          SELECT jsonb_agg(sr.seat_number ORDER BY sr.seat_number)
          FROM public.seat_reservations sr
          WHERE sr.order_id = o.id
            AND sr.status IN ('RESERVED', 'CONFIRMED', 'COMPLETED')
        ),
        (
          SELECT to_jsonb(c.selected_seats)
          FROM public.checkins c
          WHERE c.table_id = o.table_id
            AND c.selected_seats IS NOT NULL
          ORDER BY c.checked_in_at DESC
          LIMIT 1
        ),
        '[]'::jsonb
      ) AS selected_seats,
      COALESCE(
        (
          SELECT jsonb_agg(to_jsonb(oi) ORDER BY oi.id)
          FROM order_items oi
          WHERE oi.order_id = o.id
        ),
        '[]'::jsonb
      ) AS items
    FROM orders o
    WHERE o.status IN ('received', 'preparing', 'ready')
    ORDER BY o.queue_number ASC
    LIMIT 600
  )
  SELECT COALESCE(
    jsonb_agg(
      to_jsonb(active)
      ORDER BY CASE WHEN v_is_peak THEN active.queue_number ELSE -active.queue_number END ASC
    ),
    '[]'::jsonb
  )
  INTO v_active_orders
  FROM active;

  WITH served AS (
    SELECT
      o.id, o.table_id, o.customer_name, o.status,
      CASE WHEN v_is_admin THEN o.subtotal ELSE NULL END AS subtotal,
      CASE WHEN v_is_admin THEN o.gst ELSE NULL END AS gst,
      CASE WHEN v_is_admin THEN o.grand_total ELSE NULL END AS grand_total,
      o.special_instructions,
      CASE WHEN v_is_admin THEN o.payment_method ELSE NULL END AS payment_method,
      o.payment_status, o.invoice_number, o.item_count, o.queue_number,
      o.created_at, o.updated_at, o.completed_at,
      NULL::int AS fifo_rank,
      COALESCE(
        (
          SELECT jsonb_agg(sr.seat_number ORDER BY sr.seat_number)
          FROM public.seat_reservations sr
          WHERE sr.order_id = o.id
            AND sr.status IN ('RESERVED', 'CONFIRMED', 'COMPLETED')
        ),
        (
          SELECT to_jsonb(c.selected_seats)
          FROM public.checkins c
          WHERE c.table_id = o.table_id
            AND c.selected_seats IS NOT NULL
          ORDER BY c.checked_in_at DESC
          LIMIT 1
        ),
        '[]'::jsonb
      ) AS selected_seats,
      COALESCE(
        (
          SELECT jsonb_agg(to_jsonb(oi) ORDER BY oi.id)
          FROM order_items oi
          WHERE oi.order_id = o.id
        ),
        '[]'::jsonb
      ) AS items
    FROM orders o
    WHERE o.status = 'served'
    ORDER BY (o.completed_at IS NULL) DESC, (o.payment_status <> 'paid') DESC, o.updated_at DESC
    LIMIT v_safe_limit
  )
  SELECT COALESCE(
    jsonb_agg(to_jsonb(served) ORDER BY served.updated_at DESC),
    '[]'::jsonb
  )
  INTO v_served_orders
  FROM served;

  RETURN jsonb_build_object(
    'peak_limit', v_peak_limit,
    'active_count', v_active_count,
    'is_peak', v_is_peak,
    'active_orders', v_active_orders,
    'served_orders', v_served_orders
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_chef_kitchen_state(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_chef_kitchen_state(int) TO authenticated;
