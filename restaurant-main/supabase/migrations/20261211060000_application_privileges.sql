-- Keep the public customer entry points and take internal RPCs off the Data API.
REVOKE ALL ON FUNCTION
  public.place_order(int, text, text, jsonb),
  public.check_in_customer_unlocked(int, text, text, date, jsonb, int[]),
  public.set_updated_at()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.is_admin(), public.is_staff(), public.set_table_status(int, text),
  public.advance_order_status(uuid), public.cancel_order(uuid),
  public.pay_order(uuid, text, text, jsonb), public.set_peak_order_limit(int),
  public.get_chef_kitchen_state(int), public.get_admin_checkins(int),
  public.get_admin_transactions(int), public.set_e2ee_keypair(text, text),
  public.get_admin_e2ee_vault(), public.get_admin_ai_analytics(int),
  public.add_expense(text, text, numeric, date, text), public.delete_expense(uuid),
  public.set_admin_whatsapp(text), public.log_admin_ai_action(text, jsonb)
FROM PUBLIC, anon;

REVOKE ALL ON TABLE
  public.checkins, public.orders, public.order_items, public.staff,
  public.payment_transactions, public.expenses, public.admin_audit_logs,
  public.admin_report_settings, public.kitchen_settings, public.security_keys
FROM PUBLIC, anon;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE
  public.checkins, public.orders, public.order_items, public.staff,
  public.payment_transactions, public.expenses, public.admin_audit_logs,
  public.admin_report_settings, public.kitchen_settings, public.security_keys, public.tables
FROM authenticated;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE
  public.tables, public.categories, public.menu_items, public.reviews
FROM PUBLIC, anon;
REVOKE ALL ON SEQUENCE public.invoice_seq FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS orders_table_status_created_idx
  ON public.orders (table_id, status, created_at);
CREATE INDEX IF NOT EXISTS checkins_table_created_idx
  ON public.checkins (table_id, created_at DESC);

ALTER TABLE public.orders ADD CONSTRAINT orders_totals_nonnegative
  CHECK (subtotal >= 0 AND gst >= 0 AND grand_total >= 0) NOT VALID;

-- A confirmed legacy UUID may be provided by a database operator. This helper
-- has no Data API grants, and is retained for databases upgraded later.
CREATE FUNCTION private_security.disable_legacy_admin(p_user_id uuid)
RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Confirmed legacy user UUID required';
  END IF;

  UPDATE auth.users
  SET banned_until = 'infinity', encrypted_password = NULL
  WHERE id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Legacy account not found';
  END IF;
  DELETE FROM public.staff WHERE user_id = p_user_id;
  DELETE FROM auth.sessions WHERE user_id = p_user_id;
  DELETE FROM auth.refresh_tokens WHERE user_id = p_user_id::text;
END;
$$;
REVOKE ALL ON FUNCTION private_security.disable_legacy_admin(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE private_security.request_limits (
  action text NOT NULL,
  scope text NOT NULL,
  minute_start timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count > 0),
  PRIMARY KEY (action, scope)
);
ALTER TABLE private_security.request_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_security.request_limits FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private_security.consume_request_budget(
  p_action text, p_scope text, p_limit integer
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_minute timestamptz := date_trunc('minute', statement_timestamp());
  v_count integer;
BEGIN
  INSERT INTO private_security.request_limits AS limits (action, scope, minute_start, request_count)
  VALUES (p_action, p_scope, v_minute, 1)
  ON CONFLICT (action, scope) DO UPDATE
  SET minute_start = greatest(limits.minute_start, EXCLUDED.minute_start),
      request_count = CASE WHEN limits.minute_start >= EXCLUDED.minute_start
                           THEN limits.request_count + 1 ELSE 1 END
  RETURNING request_count INTO v_count;

  IF v_count > p_limit THEN
    RAISE EXCEPTION 'Too many requests. Try again in a minute.' USING ERRCODE = 'PT429';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private_security.consume_request_budget(text, text, integer)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private_security.limit_public_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_TABLE_NAME = 'reviews' THEN
    PERFORM private_security.consume_request_budget('reviews', 'restaurant', 30);
  ELSIF TG_TABLE_NAME = 'orders' THEN
    PERFORM private_security.consume_request_budget('orders', NEW.table_id::text, 20);
  ELSE
    PERFORM private_security.consume_request_budget('checkins', NEW.table_id::text, 20);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private_security.limit_public_insert() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER limit_order_inserts BEFORE INSERT ON public.orders
FOR EACH ROW EXECUTE FUNCTION private_security.limit_public_insert();
CREATE TRIGGER limit_checkin_inserts BEFORE INSERT ON public.checkins
FOR EACH ROW EXECUTE FUNCTION private_security.limit_public_insert();
CREATE TRIGGER limit_review_inserts BEFORE INSERT ON public.reviews
FOR EACH ROW EXECUTE FUNCTION private_security.limit_public_insert();

CREATE FUNCTION public.submit_feedback(
  p_name text, p_rating integer, p_comment text, p_kind text
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF coalesce(length(btrim(p_name)), 0) NOT BETWEEN 1 AND 80
    OR coalesce(length(btrim(p_comment)), 0) NOT BETWEEN 1 AND 1000
    OR coalesce(p_rating, 0) NOT BETWEEN 1 AND 5
    OR p_kind IS NULL OR p_kind NOT IN ('Feedback', 'Complaint')
    OR p_name ~ '[<>]' OR p_comment ~ '[<>]' THEN
    RAISE EXCEPTION 'Invalid feedback';
  END IF;
  INSERT INTO public.reviews (customer_name, rating, comment, dish)
  VALUES (btrim(p_name), p_rating, btrim(p_comment), p_kind);
END;
$$;

DROP POLICY IF EXISTS rev_insert_public ON public.reviews;
REVOKE INSERT ON public.reviews FROM authenticated;
REVOKE ALL ON FUNCTION public.submit_feedback(text, integer, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_feedback(text, integer, text, text)
  TO anon, authenticated;

ALTER FUNCTION public.get_admin_ai_analytics(integer) RENAME TO get_admin_ai_analytics_internal;
REVOKE ALL ON FUNCTION public.get_admin_ai_analytics_internal(integer)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_admin_ai_analytics(p_days integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  PERFORM private_security.consume_request_budget('ai', auth.uid()::text, 10);
  RETURN public.get_admin_ai_analytics_internal(p_days);
END;
$$;
REVOKE ALL ON FUNCTION public.get_admin_ai_analytics(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_ai_analytics(integer) TO authenticated;

-- Retain historical samples and label only exact seed matches.
ALTER TABLE public.reviews ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
UPDATE public.reviews AS r SET is_demo = true
FROM (VALUES
('Aarav Sharma',   5, 'Best masala dosa in town! Crispy and perfectly spiced.', 'Masala Dosa'),
  ('Priya Iyer',     5, 'The filter coffee is out of this world. Will come back!', 'Filter Coffee'),
  ('Rohan Verma',    4, 'Great biryani and quick service. Loved the ambiance.',   'Chicken Biryani'),
  ('Ananya Reddy',   5, 'Andhra meals hit the spot. Authentic flavors.',          'Andhra Meals'),
  ('Karthik Nair',   5, 'Gulab jamun was divine. Perfect end to the meal.',       'Gulab Jamun')) AS demo(customer_name, rating, comment, dish)
WHERE (r.customer_name, r.rating, r.comment, r.dish)
    = (demo.customer_name, demo.rating, demo.comment, demo.dish);

-- DEPLOYMENT.md in the supplied snapshot identifies this retired bootstrap login.
-- Match the exact historical login only. Create a replacement admin under a distinct address.
DO $$
DECLARE v_id uuid;
BEGIN
  FOR v_id IN SELECT id FROM auth.users WHERE lower(email)='admin@restaurant.com'
  LOOP
    PERFORM private_security.disable_legacy_admin(v_id);
  END LOOP;
END;
$$;
