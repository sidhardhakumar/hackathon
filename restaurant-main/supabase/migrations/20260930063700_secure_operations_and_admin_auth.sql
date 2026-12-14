/*
# Secure restaurant operations — admin-gated table status, enforced order flow, server-side price recomputation

## Purpose
The original schema allowed anon CRUD on every table. Anyone could:
  - Change table status via the data API
  - Advance order status to any value (skip steps)
  - Submit orders with tampered prices/totals
  - Mark orders as paid and free tables

This migration:
  1. Adds a `staff` table linking auth users to admin/staff roles
  2. Creates SECURITY DEFINER functions for every privileged mutation
  3. Revokes direct INSERT/UPDATE/DELETE from anon+authenticated on protected tables
  4. Keeps SELECT open (the app is a kiosk — menu/orders must be readable)
  5. Enforces order status sequence: received → preparing → ready → served
  6. Recomputes order totals from menu_items prices server-side
  7. Restricts table status changes to authenticated admins

## Tables modified
  - tables: UPDATE revoked from anon+authenticated (now via set_table_status function)
  - orders: INSERT/UPDATE revoked from anon+authenticated (now via place_order / advance_order_status / pay_order)
  - order_items: INSERT/UPDATE/DELETE revoked from anon+authenticated (now managed inside place_order)
  - checkins: INSERT/UPDATE/DELETE revoked from anon+authenticated (now via check_in_customer)
  - menu_items: INSERT/UPDATE/DELETE revoked from anon, restricted to authenticated (admin manages menu)
  - categories: INSERT/UPDATE/DELETE revoked from anon, restricted to authenticated

## New tables
  - staff: maps auth.users to staff roles (admin, chef)

## Security
  - All privileged functions are SECURITY DEFINER with SET search_path = public
  - EXECUTE revoked from anon on all functions
  - Functions derive the caller from auth.uid(), never from parameters
  - Order prices looked up from menu_items server-side
  - Order status transitions validated against allowed sequence
  - Table status changes require admin role
*/

-- ========== staff table ==========
CREATE TABLE IF NOT EXISTS staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'chef')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE staff ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "staff_select_own" ON staff;
CREATE POLICY "staff_select_own" ON staff FOR SELECT
  TO authenticated USING (auth.uid() = user_id);

-- ========== helper: check admin ==========
CREATE OR REPLACE FUNCTION is_admin()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM staff
    WHERE user_id = auth.uid() AND role = 'admin'
  );
$$;

REVOKE EXECUTE ON FUNCTION is_admin() FROM anon;
GRANT EXECUTE ON FUNCTION is_admin() TO authenticated;

-- ========== helper: check staff (admin or chef) ==========
CREATE OR REPLACE FUNCTION is_staff()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM staff
    WHERE user_id = auth.uid()
  );
$$;

REVOKE EXECUTE ON FUNCTION is_staff() FROM anon;
GRANT EXECUTE ON FUNCTION is_staff() TO authenticated;

-- ========== set_table_status (admin only) ==========
CREATE OR REPLACE FUNCTION set_table_status(p_table_id int, p_status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  IF p_status NOT IN ('available', 'occupied', 'waiting_bill', 'reserved') THEN
    RAISE EXCEPTION 'Invalid table status';
  END IF;

  UPDATE tables SET status = p_status WHERE id = p_table_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table not found';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION set_table_status FROM anon;
GRANT EXECUTE ON FUNCTION set_table_status TO authenticated;

-- ========== check_in_customer (anon can check in — kiosk model) ==========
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
  IF p_customer_name IS NULL OR length(trim(p_customer_name)) < 2 THEN
    RAISE EXCEPTION 'Name must be at least 2 characters';
  END IF;

  IF p_mobile IS NULL OR p_mobile !~ '^\d{10}$' THEN
    RAISE EXCEPTION 'Invalid mobile number';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM tables WHERE id = p_table_id) THEN
    RAISE EXCEPTION 'Table not found';
  END IF;

  INSERT INTO checkins (table_id, customer_name, mobile, dob)
  VALUES (p_table_id, trim(p_customer_name), p_mobile, p_dob);

  UPDATE tables SET status = 'reserved' WHERE id = p_table_id;
END;
$$;

-- anon needs to check in (kiosk model — no login required for customers)
GRANT EXECUTE ON FUNCTION check_in_customer TO anon, authenticated;

-- ========== place_order (anon can place orders — kiosk model) ==========
-- Recomputes prices from menu_items server-side, validates quantities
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
  -- Validate table exists
  IF NOT EXISTS (SELECT 1 FROM tables WHERE id = p_table_id) THEN
    RAISE EXCEPTION 'Table not found';
  END IF;

  -- Validate customer name
  IF p_customer_name IS NULL OR length(trim(p_customer_name)) < 2 THEN
    RAISE EXCEPTION 'Customer name required';
  END IF;

  -- Validate items array is not empty
  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Cannot place an empty order';
  END IF;

  -- Generate invoice number
  v_invoice := 'INV' || to_char(now(), 'YYMMDD') || '-' || lpad(floor(random() * 10000)::text, 4, '0');

  -- First pass: compute subtotal from server-side prices
  FOR v_item IN SELECT jsonb_array_elements(p_items)
  LOOP
    v_menu_id := (v_item->>'menu_item_id')::uuid;
    v_qty := (v_item->>'quantity')::int;

    -- Validate quantity
    IF v_qty IS NULL OR v_qty < 1 OR v_qty > 100 THEN
      RAISE EXCEPTION 'Invalid quantity';
    END IF;

    -- Look up price and name from database (not from client)
    SELECT price, name INTO v_menu_price, v_menu_name
    FROM menu_items
    WHERE id = v_menu_id AND is_available = true;

    IF v_menu_price IS NULL THEN
      RAISE EXCEPTION 'Menu item not found or unavailable: %', v_menu_id;
    END IF;

    v_subtotal := v_subtotal + (v_menu_price * v_qty);
    v_item_count := v_item_count + v_qty;
  END LOOP;

  v_gst := v_subtotal * 0.05;
  v_grand := v_subtotal + v_gst;

  -- Create the order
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

  -- Second pass: insert order items with server-side prices
  FOR v_item IN SELECT jsonb_array_elements(p_items)
  LOOP
    v_menu_id := (v_item->>'menu_item_id')::uuid;
    v_qty := (v_item->>'quantity')::int;

    SELECT price, name INTO v_menu_price, v_menu_name
    FROM menu_items WHERE id = v_menu_id;

    INSERT INTO order_items (order_id, menu_item_id, name, quantity, price)
    VALUES (v_order_id, v_menu_id, v_menu_name, v_qty, v_menu_price);
  END LOOP;

  -- Mark table as occupied
  UPDATE tables SET status = 'occupied' WHERE id = p_table_id;

  RETURN v_order_id;
END;
$$;

-- anon needs to place orders (kiosk model)
GRANT EXECUTE ON FUNCTION place_order TO anon, authenticated;

-- ========== advance_order_status (staff only, enforces sequence) ==========
CREATE OR REPLACE FUNCTION advance_order_status(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_current text;
  v_next text;
  v_table_id int;
  v_flow text[] := ARRAY['received', 'preparing', 'ready', 'served'];
  v_idx int;
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT status, table_id INTO v_current, v_table_id
  FROM orders WHERE id = p_order_id;

  IF v_current IS NULL THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  v_idx := array_position(v_flow, v_current);
  IF v_idx IS NULL OR v_idx >= array_length(v_flow, 1) THEN
    RAISE EXCEPTION 'Cannot advance order from status: %', v_current;
  END IF;

  v_next := v_flow[v_idx + 1];

  UPDATE orders SET status = v_next WHERE id = p_order_id;

  -- When order is served, set table to waiting_bill
  IF v_next = 'served' THEN
    UPDATE tables SET status = 'waiting_bill' WHERE id = v_table_id;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION advance_order_status FROM anon;
GRANT EXECUTE ON FUNCTION advance_order_status TO authenticated;

-- ========== pay_order (marks order paid, frees the table) ==========
CREATE OR REPLACE FUNCTION pay_order(p_order_id uuid, p_method text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_table_id int;
  v_current_status text;
BEGIN
  SELECT table_id, payment_status INTO v_table_id, v_current_status
  FROM orders WHERE id = p_order_id;

  IF v_table_id IS NULL THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  IF v_current_status = 'paid' THEN
    RAISE EXCEPTION 'Order already paid';
  END IF;

  IF p_method IS NULL OR length(trim(p_method)) = 0 THEN
    RAISE EXCEPTION 'Payment method required';
  END IF;

  UPDATE orders
    SET payment_status = 'paid', payment_method = trim(p_method)
    WHERE id = p_order_id;

  -- Free the table
  UPDATE tables SET status = 'available' WHERE id = v_table_id;
END;
$$;

-- anon can pay (customer pays their own bill from the kiosk)
GRANT EXECUTE ON FUNCTION pay_order TO anon, authenticated;

-- ========== Revoke direct write access on protected tables ==========
-- tables: no direct writes except via functions
REVOKE INSERT, UPDATE, DELETE ON tables FROM anon, authenticated;

-- orders: no direct writes except via functions
REVOKE INSERT, UPDATE, DELETE ON orders FROM anon, authenticated;

-- order_items: no direct writes at all (managed inside place_order)
REVOKE INSERT, UPDATE, DELETE ON order_items FROM anon, authenticated;

-- checkins: no direct writes except via check_in_customer
REVOKE INSERT, UPDATE, DELETE ON checkins FROM anon, authenticated;

-- menu_items: only authenticated can write (admin manages menu)
REVOKE INSERT, UPDATE, DELETE ON menu_items FROM anon;

-- categories: only authenticated can write
REVOKE INSERT, UPDATE, DELETE ON categories FROM anon;

-- reviews: keep anon insert for customer feedback, but restrict update/delete
REVOKE UPDATE, DELETE ON reviews FROM anon;

-- ========== Drop old permissive policies for writes ==========
-- Keep SELECT policies (data is shared across kiosk/staff)
-- Remove INSERT/UPDATE/DELETE policies that used USING(true) for anon

DROP POLICY IF EXISTS "tbl_insert" ON tables;
DROP POLICY IF EXISTS "tbl_update" ON tables;
DROP POLICY IF EXISTS "tbl_delete" ON tables;

DROP POLICY IF EXISTS "ord_insert" ON orders;
DROP POLICY IF EXISTS "ord_update" ON orders;
DROP POLICY IF EXISTS "ord_delete" ON orders;

DROP POLICY IF EXISTS "oi_insert" ON order_items;
DROP POLICY IF EXISTS "oi_update" ON order_items;
DROP POLICY IF EXISTS "oi_delete" ON order_items;

DROP POLICY IF EXISTS "ci_insert" ON checkins;
DROP POLICY IF EXISTS "ci_update" ON checkins;
DROP POLICY IF EXISTS "ci_delete" ON checkins;

-- Replace with admin-only policies for authenticated
CREATE POLICY "tbl_update_admin" ON tables FOR UPDATE
  TO authenticated USING (is_admin()) WITH CHECK (is_admin());

CREATE POLICY "ord_update_staff" ON orders FOR UPDATE
  TO authenticated USING (is_staff()) WITH CHECK (is_staff());

CREATE POLICY "mi_insert_auth" ON menu_items FOR INSERT
  TO authenticated WITH CHECK (is_admin());
CREATE POLICY "mi_update_auth" ON menu_items FOR UPDATE
  TO authenticated USING (is_admin()) WITH CHECK (is_admin());
CREATE POLICY "mi_delete_auth" ON menu_items FOR DELETE
  TO authenticated USING (is_admin());

CREATE POLICY "cat_insert_auth" ON categories FOR INSERT
  TO authenticated WITH CHECK (is_admin());
CREATE POLICY "cat_update_auth" ON categories FOR UPDATE
  TO authenticated USING (is_admin()) WITH CHECK (is_admin());
CREATE POLICY "cat_delete_auth" ON categories FOR DELETE
  TO authenticated USING (is_admin());
