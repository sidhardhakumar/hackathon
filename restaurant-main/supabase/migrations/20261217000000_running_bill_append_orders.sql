-- Running Bill / Add-On Orders:
-- When a customer at a table with an active unpaid order places another order,
-- append the new items to the existing order and recalculate subtotal, gst, grand_total, and item_count
-- instead of creating a separate bill.

CREATE OR REPLACE FUNCTION place_order(
  p_table_id int,
  p_customer_name text,
  p_special_instructions text DEFAULT '',
  p_items jsonb DEFAULT '[]'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_order_id uuid;
  v_existing_order_id uuid;
  v_existing_subtotal numeric(10,2);
  v_existing_item_count int;
  v_invoice text;
  v_added_subtotal numeric(10,2) := 0;
  v_subtotal numeric(10,2) := 0;
  v_gst numeric(10,2);
  v_grand numeric(10,2);
  v_added_item_count int := 0;
  v_item_count int := 0;
  v_item jsonb;
  v_menu_price numeric(10,2);
  v_menu_name text;
  v_qty int;
  v_menu_id uuid;
  v_clean_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tables WHERE id = p_table_id) THEN
    RAISE EXCEPTION 'Table not found';
  END IF;

  v_clean_name := trim(COALESCE(p_customer_name, ''));
  IF length(v_clean_name) < 2 OR length(v_clean_name) > 80 THEN
    RAISE EXCEPTION 'Customer name must be between 2 and 80 characters';
  END IF;
  IF v_clean_name ~ '[<>]' THEN
    RAISE EXCEPTION 'Invalid characters in customer name';
  END IF;

  IF p_special_instructions IS NOT NULL AND length(p_special_instructions) > 500 THEN
    RAISE EXCEPTION 'Special instructions too long';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Cannot place an empty order';
  END IF;

  IF jsonb_array_length(p_items) > 50 THEN
    RAISE EXCEPTION 'Too many items in one order';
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
    v_qty := (v_item->>'quantity')::int;

    IF v_qty IS NULL OR v_qty < 1 OR v_qty > 100 THEN
      RAISE EXCEPTION 'Invalid quantity';
    END IF;

    SELECT price INTO v_menu_price
    FROM menu_items
    WHERE id = v_menu_id AND is_available = true
    FOR SHARE;

    IF v_menu_price IS NULL THEN
      RAISE EXCEPTION 'Menu item not found or unavailable: %', v_menu_id;
    END IF;

    v_added_subtotal := v_added_subtotal + (v_menu_price * v_qty);
    v_added_item_count := v_added_item_count + v_qty;
  END LOOP;

  -- Check for an existing active unpaid order for this table
  SELECT id, subtotal, item_count
  INTO v_existing_order_id, v_existing_subtotal, v_existing_item_count
  FROM orders
  WHERE table_id = p_table_id
    AND payment_status = 'pending'
    AND status <> 'cancelled'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF v_existing_order_id IS NOT NULL THEN
    v_order_id := v_existing_order_id;
    v_subtotal := COALESCE(v_existing_subtotal, 0) + v_added_subtotal;
    v_gst := round(v_subtotal * 0.05, 2);
    v_grand := v_subtotal + v_gst;
    v_item_count := COALESCE(v_existing_item_count, 0) + v_added_item_count;

    UPDATE orders
    SET subtotal = v_subtotal,
        gst = v_gst,
        grand_total = v_grand,
        item_count = v_item_count,
        special_instructions = CASE
          WHEN NULLIF(trim(COALESCE(p_special_instructions, '')), '') IS NULL THEN special_instructions
          WHEN NULLIF(trim(COALESCE(special_instructions, '')), '') IS NULL THEN trim(p_special_instructions)
          ELSE special_instructions || E'\n' || trim(p_special_instructions)
        END
    WHERE id = v_order_id;
  ELSE
    v_invoice := 'INV' || to_char(now(), 'YYMMDD') || '-' || lpad(nextval('invoice_seq')::text, 5, '0');
    v_subtotal := v_added_subtotal;
    v_gst := round(v_subtotal * 0.05, 2);
    v_grand := v_subtotal + v_gst;
    v_item_count := v_added_item_count;

    INSERT INTO orders (
      table_id, customer_name, status,
      subtotal, gst, grand_total,
      special_instructions, invoice_number, item_count,
      payment_status, access_token_hash
    )
    VALUES (
      p_table_id, v_clean_name, 'received',
      v_subtotal, v_gst, v_grand,
      COALESCE(p_special_instructions, ''), v_invoice, v_item_count,
      'pending', encode(digest(gen_random_bytes(32), 'sha256'), 'hex')
    )
    RETURNING id INTO v_order_id;
  END IF;

  FOR v_item IN SELECT jsonb_array_elements(p_items)
  LOOP
    v_menu_id := (v_item->>'menu_item_id')::uuid;
    v_qty := (v_item->>'quantity')::int;

    SELECT price, name INTO v_menu_price, v_menu_name
    FROM menu_items
    WHERE id = v_menu_id AND is_available = true;

    IF v_menu_price IS NULL THEN
      RAISE EXCEPTION 'Menu item not found or unavailable: %', v_menu_id;
    END IF;

    INSERT INTO order_items (order_id, menu_item_id, name, quantity, price)
    VALUES (v_order_id, v_menu_id, v_menu_name, v_qty, v_menu_price);
  END LOOP;

  UPDATE tables SET status = 'occupied' WHERE id = p_table_id;

  RETURN v_order_id;
END;
$$;
