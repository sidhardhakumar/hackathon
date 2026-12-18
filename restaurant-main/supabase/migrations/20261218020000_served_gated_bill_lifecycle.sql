-- Served-Gated Bill Lifecycle:
-- 1. Add bill_generated flag to public.orders
-- 2. Block add-on orders once bill_generated = true; reset status = 'received' on add-on when bill_generated = false
-- 3. Add generate_order_bill RPC gated on status IN ('served', 'done')

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS bill_generated boolean NOT NULL DEFAULT false;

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
  v_order_id uuid;
  v_access_token text;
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
    IF v_existing_order.bill_generated THEN
      RAISE EXCEPTION 'Bill already generated for this session. Please book an available seat to place a new order.';
    END IF;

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
      status = 'received',
      completed_at = NULL,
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

  v_order_id := public.place_order(p_table_id, p_customer_name, p_special_instructions, p_items);

  v_access_token := encode(gen_random_bytes(32), 'hex');
  UPDATE public.orders
  SET access_token_hash = encode(digest(v_access_token::bytea, 'sha256'), 'hex')
  WHERE id = v_order_id;

  UPDATE private_security.table_holds
  SET order_id = v_order_id
  WHERE table_id = p_table_id;

  RETURN jsonb_build_object(
    'order_id', v_order_id,
    'access_token', v_access_token
  );
END;
$$;

REVOKE ALL ON FUNCTION public.place_order_secure(integer, text, text, jsonb, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.place_order_secure(integer, text, text, jsonb, text, uuid, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.generate_order_bill(
  p_order_id uuid,
  p_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions, public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  IF NOT public.is_staff() THEN
    IF p_token IS NULL
       OR p_token !~ '^[a-f0-9]{64}$'
       OR v_order.access_token_hash IS DISTINCT FROM encode(digest(p_token::bytea, 'sha256'), 'hex') THEN
      RAISE EXCEPTION 'Not authorized';
    END IF;
  END IF;

  IF v_order.status NOT IN ('served', 'done') THEN
    RAISE EXCEPTION 'Bill can only be generated after your order is served.';
  END IF;

  UPDATE public.orders
  SET
    bill_generated = true,
    updated_at = now()
  WHERE id = p_order_id;

  RETURN jsonb_build_object('bill_generated', true);
END;
$$;

REVOKE ALL ON FUNCTION public.generate_order_bill(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.generate_order_bill(uuid, text) TO anon, authenticated;
