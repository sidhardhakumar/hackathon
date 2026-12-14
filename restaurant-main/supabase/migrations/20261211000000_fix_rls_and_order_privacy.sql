/*
# Fix lingering permissive RLS policies, secure order reads, and harden RPCs

## Issues fixed
  1. categories & menu_items: `20260930063700` added admin-only `*_auth` policies
     without dropping the original `cat_insert`/`cat_update`/`cat_delete` and
     `mi_insert`/`mi_update`/`mi_delete` policies (`TO anon, authenticated USING (true)`).
     Because Postgres ORs permissive policies, any authenticated non-admin (e.g. chef)
     could still insert/update/delete categories and menu items. Dropped now.
  2. Public privileges: explicitly revoke write/select privileges from `PUBLIC` as well
     as `anon` on protected tables (`categories`, `menu_items`, `staff`, `checkins`,
     `reviews`, `orders`, `order_items`).
  3. Order privacy without breaking customer tracking/billing:
     Revoke anonymous bulk `SELECT` on `orders` and `order_items` (preventing anyone
     with the anon key from dumping all restaurant orders) and provide a
     `get_order_details(p_order_id uuid)` RPC that returns only the single order
     matching a caller-provided UUID.
  4. Input & constraint hardening: add bounds checks on `menu_items` (`rating`,
     `prep_time`), `tables` (`seats`), and validate JSON item shapes in `place_order`
     while re-checking `is_available = true` on insert.
*/

-- ========== 1. Drop leftover permissive policies on categories & menu_items ==========
DROP POLICY IF EXISTS "cat_insert" ON categories;
DROP POLICY IF EXISTS "cat_update" ON categories;
DROP POLICY IF EXISTS "cat_delete" ON categories;

DROP POLICY IF EXISTS "mi_insert" ON menu_items;
DROP POLICY IF EXISTS "mi_update" ON menu_items;
DROP POLICY IF EXISTS "mi_delete" ON menu_items;

-- ========== 2. Harden table-level privileges (PUBLIC + anon) ==========
REVOKE INSERT, UPDATE, DELETE ON categories FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON menu_items FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON staff      FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON tables     FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON checkins   FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON orders     FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON order_items FROM PUBLIC, anon, authenticated;
REVOKE UPDATE, DELETE ON reviews            FROM PUBLIC, anon;
REVOKE UPDATE         ON reviews            FROM authenticated;
REVOKE SELECT         ON checkins           FROM PUBLIC, anon;

-- ========== 3. Restrict orders & order_items SELECT to staff only ==========
DROP POLICY IF EXISTS "ord_select" ON orders;
DROP POLICY IF EXISTS "ord_select_staff" ON orders;
CREATE POLICY "ord_select_staff" ON orders FOR SELECT
  TO authenticated USING (is_staff());

DROP POLICY IF EXISTS "oi_select" ON order_items;
DROP POLICY IF EXISTS "oi_select_staff" ON order_items;
CREATE POLICY "oi_select_staff" ON order_items FOR SELECT
  TO authenticated USING (is_staff());

REVOKE SELECT ON orders      FROM PUBLIC, anon;
REVOKE SELECT ON order_items FROM PUBLIC, anon;
GRANT  SELECT ON orders      TO authenticated;
GRANT  SELECT ON order_items TO authenticated;

-- ========== 4. Single-order lookup RPC for customer tracking & billing ==========
-- Knowing the random UUIDv4 order_id acts as a capability token for that order only;
-- bulk listing of all restaurant orders by anonymous callers is no longer possible.
CREATE OR REPLACE FUNCTION get_order_details(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_order orders%ROWTYPE;
  v_items jsonb;
BEGIN
  IF p_order_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_order FROM orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(oi) ORDER BY oi.id), '[]'::jsonb)
  INTO v_items
  FROM order_items oi
  WHERE oi.order_id = p_order_id;

  RETURN jsonb_build_object(
    'order', to_jsonb(v_order),
    'items', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION get_order_details(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_order_details(uuid) TO anon, authenticated;

-- ========== 5. Additional CHECK constraints ==========
ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS menu_items_rating_check;
ALTER TABLE menu_items ADD CONSTRAINT menu_items_rating_check CHECK (rating BETWEEN 0 AND 5);

ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS menu_items_prep_time_check;
ALTER TABLE menu_items ADD CONSTRAINT menu_items_prep_time_check CHECK (prep_time > 0);

ALTER TABLE tables DROP CONSTRAINT IF EXISTS tables_seats_check;
ALTER TABLE tables ADD CONSTRAINT tables_seats_check CHECK (seats > 0);

-- ========== 6. Harden place_order item parsing & availability check ==========
CREATE OR REPLACE FUNCTION place_order(
  p_table_id int,
  p_customer_name text,
  p_special_instructions text DEFAULT '',
  p_items jsonb DEFAULT '[]'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_order_id uuid;
  v_invoice text;
  v_subtotal numeric(10,2) := 0;
  v_gst numeric(10,2);
  v_grand numeric(10,2);
  v_item_count int := 0;
  v_item jsonb;
  v_menu_price numeric(10,2);
  v_menu_name text;
  v_qty int;
  v_menu_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tables WHERE id = p_table_id) THEN
    RAISE EXCEPTION 'Table not found';
  END IF;

  IF p_customer_name IS NULL OR length(trim(p_customer_name)) < 2
     OR length(trim(p_customer_name)) > 80 THEN
    RAISE EXCEPTION 'Customer name must be between 2 and 80 characters';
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

  v_invoice := 'INV' || to_char(now(), 'YYMMDD') || '-' || lpad(nextval('invoice_seq')::text, 5, '0');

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
    WHERE id = v_menu_id AND is_available = true;

    IF v_menu_price IS NULL THEN
      RAISE EXCEPTION 'Menu item not found or unavailable: %', v_menu_id;
    END IF;

    v_subtotal := v_subtotal + (v_menu_price * v_qty);
    v_item_count := v_item_count + v_qty;
  END LOOP;

  v_gst := round(v_subtotal * 0.05, 2);
  v_grand := v_subtotal + v_gst;

  INSERT INTO orders (
    table_id, customer_name, status,
    subtotal, gst, grand_total,
    special_instructions, invoice_number, item_count,
    payment_status
  )
  VALUES (
    p_table_id, trim(p_customer_name), 'received',
    v_subtotal, v_gst, v_grand,
    COALESCE(p_special_instructions, ''), v_invoice, v_item_count,
    'pending'
  )
  RETURNING id INTO v_order_id;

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

REVOKE ALL ON FUNCTION place_order(int, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION place_order(int, text, text, jsonb) TO anon, authenticated;
