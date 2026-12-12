/*
# Smart AI Agent for Admin Analytics, Expenses & Audit Logging

## Security & Isolation
  1. All tables and RPCs are strictly `is_admin()` only.
  2. Payment Isolation: `get_admin_ai_analytics` reads ONLY aggregate `orders`
     (status, totals, timestamps), `order_items`, `menu_items`, and `expenses`.
     It NEVER accesses `payment_transactions`, `checkins`, or `security_keys`.
  3. Audit Trail: `admin_audit_logs` records expense changes, WhatsApp report
     dispatches, and AI-assisted data management actions.
*/

-- ========== 1. Expenses table (for real Profit & Loss) ==========
CREATE TABLE IF NOT EXISTS expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 120),
  category text NOT NULL DEFAULT 'other'
    CHECK (category IN ('ingredients', 'staff', 'utilities', 'rent', 'marketing', 'other')),
  amount numeric(10,2) NOT NULL CHECK (amount > 0),
  expense_date date NOT NULL DEFAULT current_date,
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 300),
  recorded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date DESC);

ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "exp_select_admin" ON expenses;
CREATE POLICY "exp_select_admin" ON expenses FOR SELECT
  TO authenticated USING (is_admin());

REVOKE ALL ON TABLE expenses FROM PUBLIC, anon, authenticated;
GRANT  SELECT ON TABLE expenses TO authenticated;

-- ========== 2. Admin WhatsApp report settings ==========
CREATE TABLE IF NOT EXISTS admin_report_settings (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  whatsapp_number text NOT NULL DEFAULT '919347722858',
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO admin_report_settings (id, whatsapp_number)
VALUES (1, '919347722858')
ON CONFLICT (id) DO NOTHING;

DROP TRIGGER IF EXISTS trg_admin_report_settings_updated ON admin_report_settings;
CREATE TRIGGER trg_admin_report_settings_updated BEFORE UPDATE ON admin_report_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE admin_report_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ars_select_admin" ON admin_report_settings;
CREATE POLICY "ars_select_admin" ON admin_report_settings FOR SELECT
  TO authenticated USING (is_admin());

REVOKE ALL ON TABLE admin_report_settings FROM PUBLIC, anon, authenticated;
GRANT  SELECT ON TABLE admin_report_settings TO authenticated;

-- ========== 3. Admin Audit Logs ==========
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (char_length(action) BETWEEN 2 AND 80),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON admin_audit_logs(created_at DESC);

ALTER TABLE admin_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "aal_select_admin" ON admin_audit_logs;
CREATE POLICY "aal_select_admin" ON admin_audit_logs FOR SELECT
  TO authenticated USING (is_admin());

REVOKE ALL ON TABLE admin_audit_logs FROM PUBLIC, anon, authenticated;
GRANT  SELECT ON TABLE admin_audit_logs TO authenticated;

-- ========== 4. Admin RPCs (Expenses, WhatsApp, Audit, Analytics) ==========
CREATE OR REPLACE FUNCTION add_expense(
  p_title text,
  p_category text,
  p_amount numeric,
  p_expense_date date DEFAULT current_date,
  p_notes text DEFAULT ''
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_clean_title text;
  v_clean_notes text;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  v_clean_title := trim(COALESCE(p_title, ''));
  IF length(v_clean_title) < 2 OR length(v_clean_title) > 120 OR v_clean_title ~ '[<>]' THEN
    RAISE EXCEPTION 'Invalid expense title';
  END IF;

  IF p_category NOT IN ('ingredients', 'staff', 'utilities', 'rent', 'marketing', 'other') THEN
    RAISE EXCEPTION 'Invalid expense category';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be greater than zero';
  END IF;

  v_clean_notes := trim(COALESCE(p_notes, ''));
  IF length(v_clean_notes) > 300 OR v_clean_notes ~ '[<>]' THEN
    RAISE EXCEPTION 'Invalid notes';
  END IF;

  INSERT INTO expenses (title, category, amount, expense_date, notes, recorded_by)
  VALUES (v_clean_title, p_category, round(p_amount, 2), COALESCE(p_expense_date, current_date), v_clean_notes, auth.uid())
  RETURNING id INTO v_id;

  INSERT INTO admin_audit_logs (admin_id, action, details)
  VALUES (auth.uid(), 'add_expense', jsonb_build_object('expense_id', v_id, 'title', v_clean_title, 'amount', round(p_amount, 2)));

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION add_expense(text, text, numeric, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION add_expense(text, text, numeric, date, text) TO authenticated;

CREATE OR REPLACE FUNCTION delete_expense(p_expense_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  DELETE FROM expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Expense not found';
  END IF;

  INSERT INTO admin_audit_logs (admin_id, action, details)
  VALUES (auth.uid(), 'delete_expense', jsonb_build_object('expense_id', p_expense_id));
END;
$$;

REVOKE ALL ON FUNCTION delete_expense(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION delete_expense(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION set_admin_whatsapp(p_phone text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_clean text;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  v_clean := regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g');
  IF length(v_clean) < 10 OR length(v_clean) > 15 THEN
    RAISE EXCEPTION 'WhatsApp number must be 10 to 15 digits with country code';
  END IF;

  INSERT INTO admin_report_settings (id, whatsapp_number)
  VALUES (1, v_clean)
  ON CONFLICT (id) DO UPDATE SET whatsapp_number = EXCLUDED.whatsapp_number;

  INSERT INTO admin_audit_logs (admin_id, action, details)
  VALUES (auth.uid(), 'update_whatsapp_number', jsonb_build_object('masked', repeat('*', GREATEST(length(v_clean) - 4, 6)) || right(v_clean, 4)));

  RETURN v_clean;
END;
$$;

REVOKE ALL ON FUNCTION set_admin_whatsapp(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION set_admin_whatsapp(text) TO authenticated;

CREATE OR REPLACE FUNCTION log_admin_ai_action(p_action text, p_details jsonb DEFAULT '{}'::jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  IF p_action IS NULL OR length(trim(p_action)) < 2 OR length(trim(p_action)) > 80 THEN
    RAISE EXCEPTION 'Invalid action';
  END IF;

  INSERT INTO admin_audit_logs (admin_id, action, details)
  VALUES (auth.uid(), trim(p_action), COALESCE(p_details, '{}'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION log_admin_ai_action(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION log_admin_ai_action(text, jsonb) TO authenticated;

-- ========== 5. Payment-Isolated AI Analytics RPC ==========
CREATE OR REPLACE FUNCTION get_admin_ai_analytics(p_days int DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_days int;
  v_whatsapp text;
  v_today_hourly jsonb;
  v_daily_series jsonb;
  v_top_dishes jsonb;
  v_expenses_list jsonb;
  v_audit_logs jsonb;
  v_summary jsonb;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  v_days := LEAST(GREATEST(COALESCE(p_days, 30), 7), 90);

  SELECT COALESCE((SELECT whatsapp_number FROM admin_report_settings WHERE id = 1), '919347722858')
  INTO v_whatsapp;

  -- Today's morning-to-evening hourly sales (6 AM .. 11 PM)
  WITH hours AS (
    SELECT generate_series(6, 23) AS hr
  ),
  agg AS (
    SELECT
      extract(hour FROM created_at)::int AS hr,
      count(*)::int AS order_count,
      COALESCE(sum(grand_total) FILTER (WHERE payment_status = 'paid'), 0)::numeric(10,2) AS revenue
    FROM orders
    WHERE created_at::date = current_date
      AND status <> 'cancelled'
    GROUP BY 1
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'hour', h.hr,
        'orders', COALESCE(a.order_count, 0),
        'revenue', COALESCE(a.revenue, 0)
      ) ORDER BY h.hr
    ),
    '[]'::jsonb
  )
  INTO v_today_hourly
  FROM hours h
  LEFT JOIN agg a ON a.hr = h.hr;

  -- Daily revenue, orders, expenses, profit for the last v_days
  WITH days AS (
    SELECT generate_series(current_date - (v_days - 1), current_date, interval '1 day')::date AS dt
  ),
  ord AS (
    SELECT
      created_at::date AS dt,
      count(*) FILTER (WHERE status <> 'cancelled')::int AS order_count,
      count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_count,
      COALESCE(sum(grand_total) FILTER (WHERE payment_status = 'paid' AND status <> 'cancelled'), 0)::numeric(10,2) AS revenue
    FROM orders
    WHERE created_at::date >= current_date - (v_days - 1)
    GROUP BY 1
  ),
  exp AS (
    SELECT
      expense_date AS dt,
      COALESCE(sum(amount), 0)::numeric(10,2) AS expenses
    FROM expenses
    WHERE expense_date >= current_date - (v_days - 1)
    GROUP BY 1
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'date', to_char(d.dt, 'YYYY-MM-DD'),
        'orders', COALESCE(o.order_count, 0),
        'cancelled', COALESCE(o.cancelled_count, 0),
        'revenue', COALESCE(o.revenue, 0),
        'expenses', COALESCE(e.expenses, 0),
        'profit', COALESCE(o.revenue, 0) - COALESCE(e.expenses, 0)
      ) ORDER BY d.dt
    ),
    '[]'::jsonb
  )
  INTO v_daily_series
  FROM days d
  LEFT JOIN ord o ON o.dt = d.dt
  LEFT JOIN exp e ON e.dt = d.dt;

  -- Top 10 dishes by quantity & revenue in period
  WITH dish_agg AS (
    SELECT
      oi.name,
      sum(oi.quantity)::int AS qty,
      sum(oi.quantity * oi.price)::numeric(10,2) AS revenue
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.created_at::date >= current_date - (v_days - 1)
      AND o.status <> 'cancelled'
    GROUP BY oi.name
    ORDER BY qty DESC
    LIMIT 10
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(dish_agg)), '[]'::jsonb)
  INTO v_top_dishes
  FROM dish_agg;

  -- Recent 30 expenses
  WITH recent_exp AS (
    SELECT id, title, category, amount, expense_date, notes, created_at
    FROM expenses
    ORDER BY expense_date DESC, created_at DESC
    LIMIT 30
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(recent_exp)), '[]'::jsonb)
  INTO v_expenses_list
  FROM recent_exp;

  -- Recent 20 audit logs
  WITH recent_logs AS (
    SELECT id, action, details, created_at
    FROM admin_audit_logs
    ORDER BY created_at DESC
    LIMIT 20
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(recent_logs)), '[]'::jsonb)
  INTO v_audit_logs
  FROM recent_logs;

  -- Summary KPIs
  SELECT jsonb_build_object(
    'today_revenue', COALESCE((SELECT sum(grand_total) FROM orders WHERE created_at::date = current_date AND payment_status = 'paid' AND status <> 'cancelled'), 0),
    'today_orders', COALESCE((SELECT count(*) FROM orders WHERE created_at::date = current_date AND status <> 'cancelled'), 0),
    'today_expenses', COALESCE((SELECT sum(amount) FROM expenses WHERE expense_date = current_date), 0),
    'period_revenue', COALESCE((SELECT sum(grand_total) FROM orders WHERE created_at::date >= current_date - (v_days - 1) AND payment_status = 'paid' AND status <> 'cancelled'), 0),
    'period_orders', COALESCE((SELECT count(*) FROM orders WHERE created_at::date >= current_date - (v_days - 1) AND status <> 'cancelled'), 0),
    'period_expenses', COALESCE((SELECT sum(amount) FROM expenses WHERE expense_date >= current_date - (v_days - 1)), 0),
    'pending_orders', COALESCE((SELECT count(*) FROM orders WHERE payment_status = 'pending' AND status <> 'cancelled'), 0),
    'available_menu_count', COALESCE((SELECT count(*) FROM menu_items WHERE is_available = true), 0)
  ) INTO v_summary;

  RETURN jsonb_build_object(
    'whatsapp_number', v_whatsapp,
    'summary', v_summary,
    'today_hourly', v_today_hourly,
    'daily_series', v_daily_series,
    'top_dishes', v_top_dishes,
    'expenses', v_expenses_list,
    'audit_logs', v_audit_logs
  );
END;
$$;

REVOKE ALL ON FUNCTION get_admin_ai_analytics(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION get_admin_ai_analytics(int) TO authenticated;
