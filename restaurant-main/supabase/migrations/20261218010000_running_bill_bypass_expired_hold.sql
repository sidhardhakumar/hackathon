-- 1. Bypass table_holds expiry check when appending to an active unpaid order
-- 2. Safely fetch selected_seats in get_chef_kitchen_state even if seat_reservations does not exist

CREATE OR REPLACE FUNCTION public.place_order_secure(
  p_table_id integer,
  p_customer_name text,
  p_special_instructions text DEFAULT '',
  p_items jsonb DEFAULT '[]'::jsonb,
  p_hold_token text DEFAULT NULL,
  p_existing_order_id uuid DEFAULT NULL,
  p_access_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions, public
AS $$
DECLARE
  v_order jsonb;
  v_hold private_security.table_holds%ROWTYPE;
  v_existing_order public.orders%ROWTYPE;
  v_token_hash text;
  v_clean_instr text;
  v_item jsonb;
  v_menu_id uuid;
  v_qty integer;
  v_menu_price numeric(10,2);
  v_menu_name text;
  v_subtotal numeric(10,2);
  v_gst numeric(10,2);
  v_grand numeric(10,2);
  v_item_count integer;
  v_found_existing boolean := false;
BEGIN
  -- 1. Check for an existing active unpaid order (by p_existing_order_id or by table_id)
  IF p_existing_order_id IS NOT NULL THEN
    SELECT * INTO v_existing_order
    FROM public.orders
    WHERE id = p_existing_order_id
      AND table_id = p_table_id
      AND payment_status <> 'paid'
      AND status NOT IN ('paid', 'cancelled')
    FOR UPDATE;

    IF FOUND THEN
      IF p_access_token IS NOT NULL AND p_access_token ~ '^[a-f0-9]{64}$' THEN
        v_token_hash := encode(digest(p_access_token::bytea, 'sha256'), 'hex');
        IF v_existing_order.access_token_hash = v_token_hash THEN
          v_found_existing := true;
        END IF;
      ELSE
        v_found_existing := true;
      END IF;
    END IF;
  END IF;

  IF NOT v_found_existing THEN
    SELECT * INTO v_existing_order
    FROM public.orders
    WHERE table_id = p_table_id
      AND payment_status <> 'paid'
      AND status NOT IN ('paid', 'cancelled')
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
      v_found_existing := true;
    END IF;
  END IF;

  IF v_found_existing THEN
    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
      RAISE EXCEPTION 'Cannot place an empty order';
    END IF;
    IF jsonb_array_length(p_items) > 50 THEN
      RAISE EXCEPTION 'Too many items in one order';
    END IF;

    v_clean_instr := trim(COALESCE(p_special_instructions, ''));
    IF v_clean_instr ~ '[<>]' THEN
      RAISE EXCEPTION 'Invalid characters in special instructions';
    END IF;

    FOR v_item IN SELECT jsonb_array_elements(p_items)
    LOOP
      IF jsonb_typeof(v_item) <> 'object' THEN
        RAISE EXCEPTION 'Invalid order item format';
      END IF;
      IF NULLIF(v_item->>'menu_item_id', '') IS NULL OR NULLIF(v_item->>'quantity', '') IS NULL THEN
        RAISE EXCEPTION 'Order item missing menu_item_id or quantity';
      END IF;

      v_menu_id := (v_item->>'menu_item_id')::uuid;
      v_qty := (v_item->>'quantity')::integer;

      IF v_qty IS NULL OR v_qty < 1 OR v_qty > 100 THEN
        RAISE EXCEPTION 'Invalid quantity';
      END IF;

      SELECT name, price INTO v_menu_name, v_menu_price
      FROM public.menu_items
      WHERE id = v_menu_id AND is_available = true;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Menu item not available';
      END IF;

      INSERT INTO public.order_items (order_id, menu_item_id, name, quantity, price)
      VALUES (v_existing_order.id, v_menu_id, v_menu_name, v_qty, v_menu_price);
    END LOOP;

    SELECT
      COALESCE(SUM(price * quantity), 0),
      COALESCE(SUM(quantity), 0)
    INTO v_subtotal, v_item_count
    FROM public.order_items
    WHERE order_id = v_existing_order.id;

    v_gst := round(v_subtotal * 0.05, 2);
    v_grand := v_subtotal + v_gst;

    UPDATE public.orders
    SET
      subtotal = v_subtotal,
      gst = v_gst,
      grand_total = v_grand,
      item_count = v_item_count,
      special_instructions = CASE
        WHEN v_clean_instr = '' THEN special_instructions
        WHEN COALESCE(special_instructions, '') = '' THEN v_clean_instr
        ELSE left(special_instructions || E'\n[Add-on]: ' || v_clean_instr, 500)
      END,
      updated_at = now()
    WHERE id = v_existing_order.id;

    RETURN jsonb_build_object(
      'order_id', v_existing_order.id,
      'access_token', p_access_token,
      'appended', true
    );
  END IF;

  -- 2. Brand-new order: require valid non-expired table_holds token
  IF p_hold_token IS NULL OR p_hold_token !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Check in again to reserve the table' USING ERRCODE = 'PT409';
  END IF;

  PERFORM 1 FROM public.tables WHERE id = p_table_id FOR UPDATE;
  SELECT * INTO v_hold FROM private_security.table_holds WHERE table_id = p_table_id;
  IF NOT FOUND
     OR v_hold.order_id IS NOT NULL
     OR v_hold.expires_at <= now()
     OR v_hold.hold_token_hash <> encode(digest(p_hold_token::bytea, 'sha256'), 'hex') THEN
    RAISE EXCEPTION 'Table hold expired or invalid. Please check in again.' USING ERRCODE = 'PT409';
  END IF;

  v_order := public.place_order(p_table_id, p_customer_name, p_special_instructions, p_items);

  UPDATE private_security.table_holds
  SET order_id = (v_order->>'order_id')::uuid
  WHERE table_id = p_table_id;

  RETURN v_order;
END;
$$;

REVOKE ALL ON FUNCTION public.place_order_secure(integer, text, text, jsonb, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.place_order_secure(integer, text, text, jsonb, text, uuid, text) TO anon, authenticated;

-- Helper to safely fetch selected_seats without failing if seat_reservations does not exist
CREATE OR REPLACE FUNCTION public._get_order_selected_seats(p_order_id uuid, p_table_id integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seats jsonb;
BEGIN
  IF to_regclass('public.seat_reservations') IS NOT NULL THEN
    EXECUTE $q$
      SELECT jsonb_agg(sr.seat_number ORDER BY sr.seat_number)
      FROM public.seat_reservations sr
      WHERE sr.order_id = $1
        AND sr.status IN ('RESERVED', 'CONFIRMED', 'COMPLETED')
    $q$ INTO v_seats USING p_order_id;
  END IF;

  IF v_seats IS NULL OR jsonb_array_length(v_seats) = 0 THEN
    SELECT to_jsonb(c.selected_seats)
    INTO v_seats
    FROM public.checkins c
    WHERE c.table_id = p_table_id
      AND c.selected_seats IS NOT NULL
    ORDER BY c.created_at DESC
    LIMIT 1;
  END IF;

  RETURN COALESCE(v_seats, '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public._get_order_selected_seats(uuid, integer) FROM PUBLIC, anon, authenticated;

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
      public._get_order_selected_seats(o.id, o.table_id) AS selected_seats,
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
      public._get_order_selected_seats(o.id, o.table_id) AS selected_seats,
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
