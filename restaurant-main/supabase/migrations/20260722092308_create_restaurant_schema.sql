/*
# Smart Restaurant Management System — Schema

1. Purpose
   Full schema for a QR-code-based South Indian restaurant ordering system.
   Single-tenant (kiosk/shared-staff model): no auth screen, so all policies
   allow anon + authenticated CRUD. Staff roles (chef/admin) are enforced at
   the UI layer, not the database layer.

2. New Tables
   - categories ........ menu categories (Breakfast, Rice, Curries, ...)
   - menu_items ........ individual dishes with price, rating, prep time, veg flag
   - tables ............ physical restaurant tables with a live status
   - checkins .......... customer check-in record at a table
   - orders ............ a placed order with status + totals
   - order_items ....... line items belonging to an order
   - reviews ........... customer testimonials / dish reviews

3. Security
   RLS enabled on every table. Policies use TO anon, authenticated with
   USING (true) / WITH CHECK (true) because all data is intentionally shared
   across the restaurant's kiosk and staff devices (no sign-in screen).

4. Notes
   - tables.id is an INT primary key = the table number shown on QR codes.
   - orders.invoice_number is a human-readable bill number generated on insert.
   - updated_at on orders/tables is maintained by triggers for realtime freshness.
*/

-- ---------- categories ----------
CREATE TABLE IF NOT EXISTS categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  icon text NOT NULL DEFAULT 'UtensilsCrossed',
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- menu_items ----------
CREATE TABLE IF NOT EXISTS menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  price numeric(10,2) NOT NULL DEFAULT 0,
  rating numeric(2,1) NOT NULL DEFAULT 4.5,
  prep_time int NOT NULL DEFAULT 15,
  is_veg boolean NOT NULL DEFAULT true,
  gradient text NOT NULL DEFAULT 'from-amber-400 to-orange-500',
  sort_order int NOT NULL DEFAULT 0,
  is_available boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- tables ----------
CREATE TABLE IF NOT EXISTS tables (
  id int PRIMARY KEY,
  status text NOT NULL DEFAULT 'available',
  seats int NOT NULL DEFAULT 4,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- checkins ----------
CREATE TABLE IF NOT EXISTS checkins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id int NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  customer_name text NOT NULL,
  mobile text NOT NULL,
  dob date,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- orders ----------
CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id int NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  customer_name text NOT NULL,
  status text NOT NULL DEFAULT 'received',
  subtotal numeric(10,2) NOT NULL DEFAULT 0,
  gst numeric(10,2) NOT NULL DEFAULT 0,
  grand_total numeric(10,2) NOT NULL DEFAULT 0,
  special_instructions text NOT NULL DEFAULT '',
  payment_method text,
  payment_status text NOT NULL DEFAULT 'pending',
  invoice_number text NOT NULL DEFAULT '',
  item_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- order_items ----------
CREATE TABLE IF NOT EXISTS order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id uuid REFERENCES menu_items(id) ON DELETE SET NULL,
  name text NOT NULL,
  quantity int NOT NULL DEFAULT 1,
  price numeric(10,2) NOT NULL DEFAULT 0
);

-- ---------- reviews ----------
CREATE TABLE IF NOT EXISTS reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_name text NOT NULL,
  rating int NOT NULL DEFAULT 5,
  comment text NOT NULL DEFAULT '',
  dish text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- indexes ----------
CREATE INDEX IF NOT EXISTS idx_menu_items_category ON menu_items(category_id);
CREATE INDEX IF NOT EXISTS idx_orders_table ON orders(table_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_checkins_table ON checkins(table_id);

-- ---------- updated_at triggers ----------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_orders_updated ON orders;
CREATE TRIGGER trg_orders_updated BEFORE UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_tables_updated ON tables;
CREATE TRIGGER trg_tables_updated BEFORE UPDATE ON tables
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- enable RLS + policies ----------
ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkins ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;

-- categories: full CRUD for anon+authenticated (shared restaurant data)
DROP POLICY IF EXISTS "cat_select" ON categories;
CREATE POLICY "cat_select" ON categories FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "cat_insert" ON categories;
CREATE POLICY "cat_insert" ON categories FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "cat_update" ON categories;
CREATE POLICY "cat_update" ON categories FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "cat_delete" ON categories;
CREATE POLICY "cat_delete" ON categories FOR DELETE TO anon, authenticated USING (true);

-- menu_items
DROP POLICY IF EXISTS "mi_select" ON menu_items;
CREATE POLICY "mi_select" ON menu_items FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "mi_insert" ON menu_items;
CREATE POLICY "mi_insert" ON menu_items FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "mi_update" ON menu_items;
CREATE POLICY "mi_update" ON menu_items FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "mi_delete" ON menu_items;
CREATE POLICY "mi_delete" ON menu_items FOR DELETE TO anon, authenticated USING (true);

-- tables
DROP POLICY IF EXISTS "tbl_select" ON tables;
CREATE POLICY "tbl_select" ON tables FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "tbl_insert" ON tables;
CREATE POLICY "tbl_insert" ON tables FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "tbl_update" ON tables;
CREATE POLICY "tbl_update" ON tables FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "tbl_delete" ON tables;
CREATE POLICY "tbl_delete" ON tables FOR DELETE TO anon, authenticated USING (true);

-- checkins
DROP POLICY IF EXISTS "ci_select" ON checkins;
CREATE POLICY "ci_select" ON checkins FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "ci_insert" ON checkins;
CREATE POLICY "ci_insert" ON checkins FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "ci_update" ON checkins;
CREATE POLICY "ci_update" ON checkins FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "ci_delete" ON checkins;
CREATE POLICY "ci_delete" ON checkins FOR DELETE TO anon, authenticated USING (true);

-- orders
DROP POLICY IF EXISTS "ord_select" ON orders;
CREATE POLICY "ord_select" ON orders FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "ord_insert" ON orders;
CREATE POLICY "ord_insert" ON orders FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "ord_update" ON orders;
CREATE POLICY "ord_update" ON orders FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "ord_delete" ON orders;
CREATE POLICY "ord_delete" ON orders FOR DELETE TO anon, authenticated USING (true);

-- order_items
DROP POLICY IF EXISTS "oi_select" ON order_items;
CREATE POLICY "oi_select" ON order_items FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "oi_insert" ON order_items;
CREATE POLICY "oi_insert" ON order_items FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "oi_update" ON order_items;
CREATE POLICY "oi_update" ON order_items FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "oi_delete" ON order_items;
CREATE POLICY "oi_delete" ON order_items FOR DELETE TO anon, authenticated USING (true);

-- reviews
DROP POLICY IF EXISTS "rev_select" ON reviews;
CREATE POLICY "rev_select" ON reviews FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "rev_insert" ON reviews;
CREATE POLICY "rev_insert" ON reviews FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "rev_update" ON reviews;
CREATE POLICY "rev_update" ON reviews FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "rev_delete" ON reviews;
CREATE POLICY "rev_delete" ON reviews FOR DELETE TO anon, authenticated USING (true);
