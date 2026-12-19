-- Strict Session Isolation, Seat Release on Payment, and Admin RLS
-- 1. Never merge a new customer's order into another customer's old unpaid order by table_id alone.
-- 2. Release checkins, table_holds, seat_reservations, and table status when an order is marked 'paid'.

-- Drop any overloaded place_order_secure signatures to prevent PGRST203
DROP FUNCTION IF EXISTS public.place_order_secure(integer, text, jsonb, text, text, uuid, text);
DROP FUNCTION IF EXISTS public.place_order_secure(integer, text, text, jsonb, text, uuid, text);
DROP FUNCTION IF EXISTS public.place_order_secure(integer, text, jsonb, text, text);
DROP FUNCTION IF EXISTS public.place_order_secure(integer, text, text, jsonb, text);

CREATE OR REPLACE FUNCTION public.place_order_secure(
  p_table_id integer,
  p_customer_name text,
  p_items jsonb,
  p_special_instructions text DEFAULT NULL,
  p_hold_token text DEFAULT NULL,
  p_existing_order_id uuid DEFAULT NULL,
  p_access_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions, public, private_security
AS $$
DECLARE
  v_existing public.orders%ROWTYPE;
  v_hold private_security.table_holds%ROWTYPE;
  v_item jsonb;
  v_menu_item_id integer;
  v_qty integer;
  v_menu public.menu_items%ROWTYPE;
  v_added_subtotal numeric(10,2) := 0;
  v_added_count integer := 0;
  v_new_subtotal numeric(10,2);
  v_new_gst numeric(10,2);
  v_new_grand numeric(10,2);
  v_new_count integer;
  v_merged_instructions text;
  v_order_id uuid;
  v_access_token text;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Order must contain at least one item';
  END IF;

  -- ONLY append when p_existing_order_id is explicitly provided by the same customer session
  IF p_existing_order_id IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.orders
    WHERE id = p_existing_order_id
      AND table_id = p_table_id
      AND payment_status <> 'paid'
      AND status NOT IN ('paid', 'cancelled')
    FOR UPDATE;

    IF FOUND THEN
      IF COALESCE(v_existing.bill_generated, false) THEN
        RAISE EXCEPTION 'Bill already generated for this session. Please book an available seat to place a new order.';
      END IF;

      FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_menu_item_id := (v_item->>'menu_item_id')::integer;
        v_qty := GREATEST(1, COALESCE((v_item->>'quantity')::integer, 1));

        SELECT * INTO v_menu FROM public.menu_items WHERE id = v_menu_item_id AND available = true;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Menu item % is not available', v_menu_item_id;
        END IF;

        INSERT INTO public.order_items (order_id, menu_item_id, name, price, quantity)
        VALUES (v_existing.id, v_menu.id, v_menu.name, v_menu.price, v_qty);

        v_added_subtotal := v_added_subtotal + (v_menu.price * v_qty);
        v_added_count := v_added_count + v_qty;
      END LOOP;

      v_new_subtotal := COALESCE(v_existing.subtotal, 0) + v_added_subtotal;
      v_new_gst := ROUND(v_new_subtotal * 0.05, 2);
      v_new_grand := v_new_subtotal + v_new_gst;
      v_new_count := COALESCE(v_existing.item_count, 0) + v_added_count;
      v_merged_instructions := CASE
        WHEN NULLIF(trim(COALESCE(p_special_instructions, '')), '') IS NULL THEN v_existing.special_instructions
        WHEN NULLIF(trim(COALESCE(v_existing.special_instructions, '')), '') IS NULL THEN trim(p_special_instructions)
        ELSE v_existing.special_instructions || ' | ' || trim(p_special_instructions)
      END;

      UPDATE public.orders
      SET subtotal = v_new_subtotal,
          gst = v_new_gst,
          grand_total = v_new_grand,
          item_count = v_new_count,
          special_instructions = v_merged_instructions,
          status = 'received',
          completed_at = NULL
      WHERE id = v_existing.id;

      RETURN jsonb_build_object(
        'order_id', v_existing.id,
        'access_token', p_access_token,
        'appended', true
      );
    END IF;
  END IF;

  -- Brand-new order: validate hold token
  IF p_hold_token IS NULL OR length(trim(p_hold_token)) = 0 THEN
    RAISE EXCEPTION 'Table reservation expired or missing';
  END IF;

  SELECT * INTO v_hold
  FROM private_security.table_holds
  WHERE table_id = p_table_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_hold.expires_at <= now()
     OR v_hold.token_hash <> encode(digest(p_hold_token::bytea, 'sha256'), 'hex') THEN
    RAISE EXCEPTION 'Table reservation expired';
  END IF;

  v_order_id := public.place_order(p_table_id, p_customer_name, COALESCE(p_special_instructions, ''), p_items);
  v_access_token := encode(gen_random_bytes(32), 'hex');

  UPDATE public.orders
  SET access_token_hash = encode(digest(v_access_token::bytea, 'sha256'), 'hex')
  WHERE id = v_order_id;

  UPDATE private_security.table_holds
  SET order_id = v_order_id
  WHERE table_id = p_table_id
    AND token_hash = v_hold.token_hash;

  RETURN jsonb_build_object(
    'order_id', v_order_id,
    'access_token', v_access_token
  );
END;
$$;

REVOKE ALL ON FUNCTION public.place_order_secure(integer, text, jsonb, text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.place_order_secure(integer, text, jsonb, text, text, uuid, text) TO anon, authenticated;

-- Release seats, holds, checkins, and table status when an order is marked 'paid'
CREATE OR REPLACE FUNCTION public.auto_release_table_on_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_security
AS $$
BEGIN
  IF NEW.payment_status = 'paid' AND COALESCE(OLD.payment_status, '') <> 'paid' THEN
    IF to_regclass('public.seat_reservations') IS NOT NULL THEN
      EXECUTE 'UPDATE public.seat_reservations SET status = ''COMPLETED'', updated_at = now() WHERE order_id = $1 AND status IN (''RESERVED'', ''CONFIRMED'')'
      USING NEW.id;
    END IF;

    DELETE FROM private_security.table_holds
    WHERE order_id = NEW.id OR table_id = NEW.table_id;

    UPDATE public.checkins
    SET booking_status = 'rejected'
    WHERE table_id = NEW.table_id
      AND booking_status <> 'rejected';

    UPDATE public.tables
    SET status = 'available'
    WHERE id = NEW.table_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auto_release_table_on_payment ON public.orders;
CREATE TRIGGER trg_auto_release_table_on_payment
  AFTER UPDATE OF payment_status ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_release_table_on_payment();

GRANT UPDATE ON public.orders, public.tables TO authenticated;

DROP POLICY IF EXISTS "Admins can update orders" ON public.orders;
CREATE POLICY "Admins can update orders"
  ON public.orders FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

NOTIFY pgrst, 'reload schema';
