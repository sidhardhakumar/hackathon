-- Running Bill / Add-On Orders for active customers
-- Allows appending new items to an existing active unpaid order for the same table & customer session
-- instead of creating a separate bill, while remaining backward-compatible with hold-based new orders.

DROP FUNCTION IF EXISTS public.place_order_secure(integer, text, text, jsonb, text);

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
BEGIN
  -- 1. Check if caller is appending to an active unpaid order for the same table & session
  IF p_existing_order_id IS NOT NULL
     AND p_access_token IS NOT NULL
     AND p_access_token ~ '^[a-f0-9]{64}$'
  THEN
    v_token_hash := encode(digest(p_access_token::bytea, 'sha256'), 'hex');

    SELECT * INTO v_existing_order
    FROM public.orders
    WHERE id = p_existing_order_id
    FOR UPDATE;

    IF FOUND
       AND v_existing_order.table_id = p_table_id
       AND v_existing_order.payment_status <> 'paid'
       AND v_existing_order.status NOT IN ('paid', 'cancelled')
       AND v_existing_order.access_token_hash = v_token_hash
    THEN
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
        VALUES (p_existing_order_id, v_menu_id, v_menu_name, v_qty, v_menu_price);
      END LOOP;

      SELECT
        COALESCE(SUM(price * quantity), 0),
        COALESCE(SUM(quantity), 0)
      INTO v_subtotal, v_item_count
      FROM public.order_items
      WHERE order_id = p_existing_order_id;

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
      WHERE id = p_existing_order_id;

      RETURN jsonb_build_object(
        'order_id', p_existing_order_id,
        'access_token', p_access_token,
        'appended', true
      );
    END IF;
  END IF;

  -- 2. Otherwise, create a new order using the table hold token
  IF p_hold_token IS NULL OR p_hold_token !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Check in again to reserve the table' USING ERRCODE = 'PT409';
  END IF;

  PERFORM 1 FROM public.tables WHERE id = p_table_id FOR UPDATE;
  SELECT * INTO v_hold FROM private_security.table_holds WHERE table_id = p_table_id;
  IF NOT FOUND
     OR v_hold.order_id IS NOT NULL
     OR v_hold.expires_at <= statement_timestamp()
     OR v_hold.token_hash <> encode(digest(p_hold_token::bytea, 'sha256'), 'hex')
  THEN
    RAISE EXCEPTION 'Check in again to reserve the table' USING ERRCODE = 'PT409';
  END IF;

  v_order := public.place_held_order_internal(p_table_id, p_customer_name, p_special_instructions, p_items);
  UPDATE private_security.table_holds SET order_id = (v_order->>'order_id')::uuid WHERE table_id = p_table_id;
  UPDATE public.tables SET status = 'reserved' WHERE id = p_table_id;
  RETURN v_order;
END;
$$;

REVOKE ALL ON FUNCTION public.place_order_secure(integer, text, text, jsonb, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_order_secure(integer, text, text, jsonb, text, uuid, text) TO anon, authenticated;
