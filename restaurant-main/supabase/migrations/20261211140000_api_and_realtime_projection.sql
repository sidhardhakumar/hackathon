-- Realtime can signal changes without granting client reads of stored token hashes.
REVOKE SELECT ON public.orders FROM PUBLIC,anon,authenticated;
GRANT SELECT (id,table_id,status,payment_status,created_at,updated_at,completed_at)
ON public.orders TO authenticated;
REVOKE SELECT ON public.checkins, public.security_keys, public.payment_transactions
FROM PUBLIC,anon,authenticated;

CREATE INDEX IF NOT EXISTS orders_queue_active_idx ON public.orders(queue_number)
WHERE status IN ('received','preparing','ready');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime' AND NOT puballtables) THEN
    IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime'
      AND schemaname='public' AND tablename='orders') THEN
      ALTER PUBLICATION supabase_realtime DROP TABLE public.orders;
    END IF;
    ALTER PUBLICATION supabase_realtime ADD TABLE public.orders
      (id,table_id,status,payment_status,created_at,updated_at,completed_at);

    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime'
      AND schemaname='public' AND tablename='tables') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.tables;
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION get_order_details(
  p_order_id uuid,
  p_access_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_order orders%ROWTYPE;
  v_items jsonb;
  v_token_ok boolean := false;
  v_is_staff boolean := false;
  v_is_admin boolean := false;
  v_order_json jsonb;
BEGIN
  IF p_order_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_order FROM orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_is_staff := is_staff();
  v_is_admin := is_admin();

  IF p_access_token ~ '^[a-f0-9]{64}$' AND v_order.access_token_hash IS NOT NULL THEN
    v_token_ok := (
      encode(digest(p_access_token::bytea, 'sha256'), 'hex') = v_order.access_token_hash
    );
  END IF;

  IF NOT v_is_staff AND NOT v_token_ok THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(oi) ORDER BY oi.id), '[]'::jsonb)
  INTO v_items
  FROM order_items oi
  WHERE oi.order_id = p_order_id;

  v_order_json := to_jsonb(v_order) - 'access_token_hash';

  -- Non-admin staff (chefs) do not need payment method details
  IF v_is_staff AND NOT v_is_admin AND NOT v_token_ok THEN
    v_order_json := v_order_json || jsonb_build_object('payment_method', NULL);
  END IF;

  RETURN jsonb_build_object(
    'order', v_order_json,
    'items', v_items
  );
END;
$$;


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
    WHERE id = v_menu_id AND is_available = true
    FOR SHARE;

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
    payment_status, access_token_hash
  )
  VALUES (
    p_table_id, v_clean_name, 'received',
    v_subtotal, v_gst, v_grand,
    COALESCE(p_special_instructions, ''), v_invoice, v_item_count,
    'pending', encode(digest(gen_random_bytes(32), 'sha256'), 'hex')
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


-- Customers receive a content-free invalidation on a topic derived from their
-- order token. The bill snapshot still requires the original bearer token.
CREATE FUNCTION private_security.signal_bill_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,extensions,public
AS $$
BEGIN
  IF NEW.access_token_hash IS NOT NULL
    AND to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL THEN
    PERFORM realtime.send('{}'::jsonb,'bill_changed',
      'bill:' || encode(digest(('spicy-bill:' || NEW.access_token_hash)::bytea,'sha256'),'hex'),false);
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Polling is the fallback when Realtime is disabled or unavailable.
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private_security.signal_bill_update() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER signal_bill_update AFTER UPDATE ON public.orders
FOR EACH ROW EXECUTE FUNCTION private_security.signal_bill_update();
