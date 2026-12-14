/*
# Production hardening

## Fixes
  1. Functions: Postgres grants EXECUTE to PUBLIC by default, so `REVOKE ... FROM anon`
     alone did not remove anon access. We now revoke from PUBLIC and grant explicitly.
  2. pay_order is STAFF ONLY. Previously any anonymous caller could mark any order as
     paid (order ids are listable via the open SELECT policy) and free any table.
     There is no real payment gateway in this app, so payment must be confirmed by staff.
  3. cancel_order(): new staff-only RPC. The admin "Cancel" button used a direct UPDATE
     on orders, which the previous migration revoked, so it always failed.
  4. checkins: anon SELECT removed. It exposed every customer's name, mobile number
     and date of birth to anyone holding the public anon key. Staff-only now.
  5. reviews: complaints are no longer publicly readable; anon UPDATE/DELETE policies
     removed; inserts are validated.
  6. place_order / check_in_customer: input length limits, unique invoice numbers (sequence),
     check-in no longer overwrites the status of an occupied table.
  7. CHECK constraints for status/rating/price/quantity columns.
*/

-- ========== 1. Constraints ==========
ALTER TABLE tables DROP CONSTRAINT IF EXISTS tables_status_check;
ALTER TABLE tables ADD CONSTRAINT tables_status_check
  CHECK (status IN ('available', 'occupied', 'waiting_bill', 'reserved'));

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('received', 'preparing', 'ready', 'served', 'cancelled'));

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_payment_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_payment_status_check
  CHECK (payment_status IN ('pending', 'paid'));

ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS menu_items_price_check;
ALTER TABLE menu_items ADD CONSTRAINT menu_items_price_check CHECK (price >= 0);

ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_quantity_check;
ALTER TABLE order_items ADD CONSTRAINT order_items_quantity_check CHECK (quantity BETWEEN 1 AND 100);

ALTER TABLE reviews DROP CONSTRAINT IF EXISTS reviews_rating_check;
ALTER TABLE reviews ADD CONSTRAINT reviews_rating_check CHECK (rating BETWEEN 1 AND 5);
ALTER TABLE reviews DROP CONSTRAINT IF EXISTS reviews_lengths_check;
ALTER TABLE reviews ADD CONSTRAINT reviews_lengths_check
  CHECK (char_length(customer_name) BETWEEN 1 AND 80 AND char_length(comment) <= 1000);

-- ========== 2. Invoice numbers: unique, sequence-based ==========
CREATE SEQUENCE IF NOT EXISTS invoice_seq;

-- ========== 3. Helper functions: pin search_path ==========
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ========== 4. check_in_customer (anon allowed) ==========
CREATE OR REPLACE FUNCTION check_in_customer(
  p_table_id int,
  p_customer_name text,
  p_mobile text,
  p_dob date
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF p_customer_name IS NULL OR length(trim(p_customer_name)) < 2
     OR length(trim(p_customer_name)) > 80 THEN
    RAISE EXCEPTION 'Name must be between 2 and 80 characters';
  END IF;

  IF p_mobile IS NULL OR p_mobile !~ '^\d{10}$' THEN
    RAISE EXCEPTION 'Invalid mobile number';
  END IF;

  IF p_dob IS NOT NULL AND (p_dob > current_date OR p_dob < date '1900-01-01') THEN
    RAISE EXCEPTION 'Invalid date of birth';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM tables WHERE id = p_table_id) THEN
    RAISE EXCEPTION 'Table not found';
  END IF;

  INSERT INTO checkins (table_id, customer_name, mobile, dob)
  VALUES (p_table_id, trim(p_customer_name), p_mobile, p_dob);

  -- Only reserve a free table; never clobber an occupied / waiting_bill table.
  UPDATE tables SET status = 'reserved'
  WHERE id = p_table_id AND status = 'available';
END;
$$;

-- ========== 5. place_order (anon allowed) ==========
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
    FROM menu_items WHERE id = v_menu_id;

    INSERT INTO order_items (order_id, menu_item_id, name, quantity, price)
    VALUES (v_order_id, v_menu_id, v_menu_name, v_qty, v_menu_price);
  END LOOP;

  UPDATE tables SET status = 'occupied' WHERE id = p_table_id;

  RETURN v_order_id;
END;
$$;

-- ========== 6. pay_order: STAFF ONLY ==========
CREATE OR REPLACE FUNCTION pay_order(p_order_id uuid, p_method text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_table_id int;
  v_current_status text;
  v_order_status text;
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT table_id, payment_status, status
  INTO v_table_id, v_current_status, v_order_status
  FROM orders WHERE id = p_order_id;

  IF v_table_id IS NULL THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  IF v_order_status = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot pay a cancelled order';
  END IF;

  IF v_current_status = 'paid' THEN
    RAISE EXCEPTION 'Order already paid';
  END IF;

  IF p_method IS NULL OR p_method NOT IN
     ('razorpay', 'upi', 'gpay', 'phonepe', 'paytm', 'card', 'cash') THEN
    RAISE EXCEPTION 'Invalid payment method';
  END IF;

  UPDATE orders
    SET payment_status = 'paid', payment_method = p_method
    WHERE id = p_order_id;

  -- Free the table only when nothing else on it is still unpaid.
  IF NOT EXISTS (
    SELECT 1 FROM orders
    WHERE table_id = v_table_id
      AND id <> p_order_id
      AND payment_status = 'pending'
      AND status <> 'cancelled'
  ) THEN
    UPDATE tables SET status = 'available' WHERE id = v_table_id;
  END IF;
END;
$$;

-- ========== 7. cancel_order: staff only (replaces a broken direct UPDATE) ==========
CREATE OR REPLACE FUNCTION cancel_order(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_table_id int;
  v_status text;
  v_payment text;
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT table_id, status, payment_status INTO v_table_id, v_status, v_payment
  FROM orders WHERE id = p_order_id;

  IF v_table_id IS NULL THEN
    RAISE EXCEPTION 'Order not found';
  END IF;
  IF v_status = 'cancelled' THEN
    RAISE EXCEPTION 'Order already cancelled';
  END IF;
  IF v_payment = 'paid' THEN
    RAISE EXCEPTION 'Cannot cancel a paid order';
  END IF;

  UPDATE orders SET status = 'cancelled' WHERE id = p_order_id;

  IF NOT EXISTS (
    SELECT 1 FROM orders
    WHERE table_id = v_table_id
      AND payment_status = 'pending'
      AND status <> 'cancelled'
  ) THEN
    UPDATE tables SET status = 'available' WHERE id = v_table_id;
  END IF;
END;
$$;

-- ========== 8. Function privileges (revoke from PUBLIC, not just anon) ==========
REVOKE ALL ON FUNCTION is_admin()                                     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION is_staff()                                     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION set_table_status(int, text)                    FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION advance_order_status(uuid)                     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION pay_order(uuid, text)                          FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION cancel_order(uuid)                             FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION check_in_customer(int, text, text, date)       FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION place_order(int, text, text, jsonb)            FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION is_admin()                                  TO authenticated;
GRANT EXECUTE ON FUNCTION is_staff()                                  TO authenticated;
GRANT EXECUTE ON FUNCTION set_table_status(int, text)                 TO authenticated;
GRANT EXECUTE ON FUNCTION advance_order_status(uuid)                  TO authenticated;
GRANT EXECUTE ON FUNCTION pay_order(uuid, text)                       TO authenticated;
GRANT EXECUTE ON FUNCTION cancel_order(uuid)                          TO authenticated;

-- Customer-facing kiosk actions: the only anon-callable functions.
GRANT EXECUTE ON FUNCTION check_in_customer(int, text, text, date)    TO anon, authenticated;
GRANT EXECUTE ON FUNCTION place_order(int, text, text, jsonb)         TO anon, authenticated;

-- ========== 9. checkins: PII -> staff only ==========
DROP POLICY IF EXISTS "ci_select" ON checkins;
DROP POLICY IF EXISTS "ci_select_staff" ON checkins;
CREATE POLICY "ci_select_staff" ON checkins FOR SELECT
  TO authenticated USING (is_staff());

REVOKE SELECT ON checkins FROM anon;

-- ========== 10. reviews ==========
DROP POLICY IF EXISTS "rev_select" ON reviews;
DROP POLICY IF EXISTS "rev_update" ON reviews;
DROP POLICY IF EXISTS "rev_delete" ON reviews;
DROP POLICY IF EXISTS "rev_insert" ON reviews;
DROP POLICY IF EXISTS "rev_select_public" ON reviews;
DROP POLICY IF EXISTS "rev_select_staff" ON reviews;
DROP POLICY IF EXISTS "rev_insert_public" ON reviews;
DROP POLICY IF EXISTS "rev_delete_admin" ON reviews;

-- Public can read feedback, but not complaints.
CREATE POLICY "rev_select_public" ON reviews FOR SELECT
  TO anon, authenticated USING (dish IS DISTINCT FROM 'Complaint');
-- Staff can read everything.
CREATE POLICY "rev_select_staff" ON reviews FOR SELECT
  TO authenticated USING (is_staff());

CREATE POLICY "rev_insert_public" ON reviews FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    rating BETWEEN 1 AND 5
    AND char_length(trim(customer_name)) BETWEEN 1 AND 80
    AND char_length(comment) <= 1000
    AND (dish IS NULL OR dish IN ('Feedback', 'Complaint'))
  );

CREATE POLICY "rev_delete_admin" ON reviews FOR DELETE
  TO authenticated USING (is_admin());

REVOKE UPDATE ON reviews FROM anon, authenticated;
REVOKE DELETE ON reviews FROM anon;

-- ========== 11. Dead / redundant policies ==========
-- Direct writes on these tables are revoked and go through the RPCs above.
DROP POLICY IF EXISTS "tbl_update_admin" ON tables;
DROP POLICY IF EXISTS "ord_update_staff" ON orders;
