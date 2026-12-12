CREATE TABLE private_security.booking_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  hold_minutes integer NOT NULL CHECK (hold_minutes BETWEEN 1 AND 60)
);
INSERT INTO private_security.booking_settings VALUES (1,10);
ALTER TABLE private_security.booking_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_security.booking_settings FROM PUBLIC, anon, authenticated;

CREATE TABLE private_security.table_holds (
  table_id integer PRIMARY KEY REFERENCES public.tables(id) ON DELETE RESTRICT,
  order_id uuid UNIQUE REFERENCES public.orders(id) ON DELETE RESTRICT,
  token_hash text NOT NULL,
  selected_seats integer[] NOT NULL,
  expires_at timestamptz NOT NULL,
  confirmed_at timestamptz
);
CREATE INDEX table_holds_expiry_idx ON private_security.table_holds(expires_at) WHERE confirmed_at IS NULL;
ALTER TABLE private_security.table_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_security.table_holds FROM PUBLIC, anon, authenticated;

ALTER TABLE public.orders ADD COLUMN completed_at timestamptz;

CREATE TABLE public.order_status_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('received','preparing','ready','served','cancelled','done')),
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_status_history_order_idx ON public.order_status_history(order_id,id);
ALTER TABLE public.order_status_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_status_history FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private_security.record_order_status()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.order_status_history(order_id,status,actor_id) VALUES (NEW.id,NEW.status,auth.uid());
  ELSIF NEW.status IS DISTINCT FROM OLD.status OR NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
    INSERT INTO public.order_status_history(order_id,status,actor_id)
    VALUES (NEW.id, CASE WHEN NEW.completed_at IS NOT NULL THEN 'done' ELSE NEW.status END, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private_security.record_order_status() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER record_order_status AFTER INSERT OR UPDATE OF status,completed_at ON public.orders
FOR EACH ROW EXECUTE FUNCTION private_security.record_order_status();

DROP FUNCTION public.check_in_customer(integer,text,text,date,jsonb,integer[]);
CREATE FUNCTION public.check_in_customer(
  p_table_id integer, p_customer_name text, p_mobile text, p_dob date DEFAULT NULL,
  p_e2ee_payload jsonb DEFAULT NULL, p_selected_seats integer[] DEFAULT '{}'
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, extensions, public
AS $$
DECLARE
  v_status text;
  v_token text;
  v_expires timestamptz;
BEGIN
  IF coalesce(cardinality(p_selected_seats),0) < 1 OR cardinality(p_selected_seats) > 100
    OR EXISTS (SELECT 1 FROM unnest(p_selected_seats) AS s WHERE s IS NULL)
  THEN RAISE EXCEPTION 'At least one seat must be selected'; END IF;

  SELECT status INTO v_status FROM public.tables WHERE id = p_table_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Table not found'; END IF;
  IF v_status <> 'available' OR EXISTS (SELECT 1 FROM private_security.table_holds WHERE table_id=p_table_id)
    THEN RAISE EXCEPTION 'Table already occupied' USING ERRCODE = 'PT409'; END IF;

  PERFORM public.check_in_customer_unlocked(p_table_id,p_customer_name,p_mobile,p_dob,p_e2ee_payload,p_selected_seats);
  v_token := encode(gen_random_bytes(32),'hex');
  SELECT now() + make_interval(mins => hold_minutes) INTO v_expires
  FROM private_security.booking_settings WHERE id=1;
  INSERT INTO private_security.table_holds(table_id,token_hash,selected_seats,expires_at)
  VALUES(p_table_id,encode(digest(v_token::bytea,'sha256'),'hex'),p_selected_seats,v_expires);

  RETURN jsonb_build_object('hold_token',v_token,'expires_at',v_expires);
END;
$$;
REVOKE ALL ON FUNCTION public.check_in_customer(integer,text,text,date,jsonb,integer[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_in_customer(integer,text,text,date,jsonb,integer[]) TO anon, authenticated;

ALTER FUNCTION public.place_order_secure(integer,text,text,jsonb) RENAME TO place_held_order_internal;
REVOKE ALL ON FUNCTION public.place_held_order_internal(integer,text,text,jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.place_order_secure(
  p_table_id integer,p_customer_name text,p_special_instructions text DEFAULT '',
  p_items jsonb DEFAULT '[]',p_hold_token text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, extensions, public
AS $$
DECLARE
  v_order jsonb;
  v_hold private_security.table_holds%ROWTYPE;
BEGIN
  IF p_hold_token IS NULL OR p_hold_token !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Check in again to reserve the table' USING ERRCODE = 'PT409';
  END IF;
  PERFORM 1 FROM public.tables WHERE id=p_table_id FOR UPDATE;
  SELECT * INTO v_hold FROM private_security.table_holds WHERE table_id=p_table_id;
  IF NOT FOUND OR v_hold.order_id IS NOT NULL OR v_hold.expires_at <= statement_timestamp()
    OR v_hold.token_hash <> encode(digest(p_hold_token::bytea,'sha256'),'hex')
  THEN RAISE EXCEPTION 'Check in again to reserve the table' USING ERRCODE = 'PT409'; END IF;

  v_order := public.place_held_order_internal(p_table_id,p_customer_name,p_special_instructions,p_items);
  UPDATE private_security.table_holds SET order_id=(v_order->>'order_id')::uuid WHERE table_id=p_table_id;
  UPDATE public.tables SET status='reserved' WHERE id=p_table_id;
  RETURN v_order;
END;
$$;
REVOKE ALL ON FUNCTION public.place_order_secure(integer,text,text,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_order_secure(integer,text,text,jsonb,text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_table_seat_status(p_table_id integer)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('table_id',t.id,'total_seats',t.seats,'status',t.status,
    'occupied_seats', CASE WHEN t.status='available' THEN to_jsonb(ARRAY[]::integer[])
      ELSE (SELECT jsonb_agg(i) FROM generate_series(1,t.seats) AS i) END)
  FROM public.tables AS t WHERE t.id=p_table_id
$$;

CREATE FUNCTION private_security.confirm_paid_hold()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.payment_status IS DISTINCT FROM NEW.payment_status AND NEW.payment_status='paid' THEN
    UPDATE private_security.table_holds SET confirmed_at=coalesce(confirmed_at,now())
    WHERE order_id=NEW.id;
    IF FOUND THEN
      UPDATE public.tables SET status=CASE WHEN NEW.status='served' THEN 'waiting_bill' ELSE 'occupied' END
      WHERE id=NEW.table_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private_security.confirm_paid_hold() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER confirm_paid_hold AFTER UPDATE OF payment_status ON public.orders
FOR EACH ROW EXECUTE FUNCTION private_security.confirm_paid_hold();

CREATE FUNCTION public.complete_order(p_order_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_order FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR v_order.status <> 'served' OR v_order.payment_status <> 'paid' THEN
    RAISE EXCEPTION 'Order must be served and paid';
  END IF;
  IF v_order.completed_at IS NOT NULL THEN RETURN; END IF;
  UPDATE public.orders SET completed_at=now() WHERE id=p_order_id;
  DELETE FROM private_security.table_holds WHERE order_id=p_order_id;
  IF NOT EXISTS (SELECT 1 FROM private_security.table_holds WHERE table_id=v_order.table_id)
    AND NOT EXISTS (
      SELECT 1 FROM public.orders WHERE table_id=v_order.table_id AND id<>p_order_id
      AND status<>'cancelled' AND completed_at IS NULL AND
        (status<>'served' OR payment_status IN ('pending','partially_paid'))
    )
  THEN UPDATE public.tables SET status='available' WHERE id=v_order.table_id; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_order(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_order(uuid) TO authenticated;

CREATE FUNCTION public.get_order_history(p_order_id uuid,p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT (private_security.has_bill_token(p_order_id,p_token) OR public.is_staff()) THEN
    RAISE EXCEPTION 'Order unavailable' USING ERRCODE='42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('status',status,'recorded_at',recorded_at) ORDER BY id),'[]')
          FROM public.order_status_history WHERE order_id=p_order_id);
END;
$$;
REVOKE ALL ON FUNCTION public.get_order_history(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_order_history(uuid,text) TO anon, authenticated;

CREATE FUNCTION public.expire_table_holds()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  v_candidate private_security.table_holds%ROWTYPE;
  v_count integer := 0;
BEGIN
  FOR v_candidate IN
    SELECT * FROM private_security.table_holds
    WHERE confirmed_at IS NULL AND expires_at <= statement_timestamp()
    ORDER BY expires_at LIMIT 100
  LOOP
    IF v_candidate.order_id IS NOT NULL THEN
      PERFORM 1 FROM public.orders
      WHERE id=v_candidate.order_id AND payment_status='pending'
      FOR UPDATE SKIP LOCKED;
      IF NOT FOUND OR EXISTS (
        SELECT 1 FROM public.razorpay_attempts WHERE order_id=v_candidate.order_id
      ) THEN CONTINUE; END IF;
    END IF;
    PERFORM 1 FROM public.tables WHERE id=v_candidate.table_id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
    DELETE FROM private_security.table_holds
    WHERE table_id=v_candidate.table_id AND confirmed_at IS NULL
      AND order_id IS NOT DISTINCT FROM v_candidate.order_id
      AND token_hash=v_candidate.token_hash AND expires_at <= statement_timestamp();
    IF NOT FOUND THEN CONTINUE; END IF;
    UPDATE public.orders SET status='cancelled' WHERE id=v_candidate.order_id AND status<>'cancelled';
    UPDATE public.tables SET status='available' WHERE id=v_candidate.table_id;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.expire_table_holds() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_table_holds() TO service_role;

CREATE OR REPLACE FUNCTION advance_order_status(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_current text;
  v_next text;
  v_table_id int;
  v_queue_num bigint;
  v_flow text[] := ARRAY['received', 'preparing', 'ready', 'served'];
  v_idx int;
  v_peak_limit int;
  v_active_count int;
  v_fifo_rank int;
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT status, table_id, queue_number
  INTO v_current, v_table_id, v_queue_num
  FROM orders
  WHERE id = p_order_id FOR UPDATE;

  IF v_current IS NULL THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  v_idx := array_position(v_flow, v_current);
  IF v_idx IS NULL OR v_idx >= array_length(v_flow, 1) THEN
    RAISE EXCEPTION 'Cannot advance order from status: %', v_current;
  END IF;

  -- Enforce strict FIFO window ONLY when peak kitchen capacity is reached
  IF v_current = 'received' THEN
    SELECT COALESCE((SELECT peak_order_limit FROM kitchen_settings WHERE id = 1), 10)
    INTO v_peak_limit;

    SELECT count(*)::int INTO v_active_count
    FROM orders
    WHERE status IN ('received', 'preparing', 'ready');

    IF v_active_count >= v_peak_limit THEN
      SELECT 1 + count(*)::int INTO v_fifo_rank
      FROM orders
      WHERE status IN ('received', 'preparing', 'ready')
        AND queue_number < v_queue_num;

      IF v_fifo_rank > v_peak_limit THEN
        RAISE EXCEPTION 'Peak capacity reached (% active). Serve earlier FIFO orders first (queue #% > limit %).',
          v_active_count, v_fifo_rank, v_peak_limit;
      END IF;
    END IF;
  END IF;

  v_next := v_flow[v_idx + 1];

  UPDATE orders SET status = v_next WHERE id = p_order_id;

  -- When order is served, set table to waiting_bill
  IF v_next = 'served' THEN
    UPDATE tables SET status = 'waiting_bill' WHERE id = v_table_id
    AND NOT EXISTS (SELECT 1 FROM private_security.table_holds
      WHERE order_id = p_order_id AND confirmed_at IS NULL);
  END IF;
END;
$$;


CREATE OR REPLACE FUNCTION record_staff_payment(
  p_order_id uuid,
  p_method text,
  p_reference text DEFAULT NULL,
  p_e2ee_payload jsonb DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, extensions, private_security
AS $$
DECLARE
  v_table_id int;
  v_current_status text;
  v_order_status text;
  v_grand_total numeric(10,2);
  v_invoice text;
  v_enc_key text;
  v_hmac_key text;
  v_clean_ref text;
  v_now timestamptz := now();
  v_hmac_input text;
  v_hmac text;
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT table_id, payment_status, status, grand_total, invoice_number
  INTO v_table_id, v_current_status, v_order_status, v_grand_total, v_invoice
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

  v_clean_ref := NULLIF(trim(COALESCE(p_reference, '')), '');
  IF v_clean_ref IS NOT NULL AND (length(v_clean_ref) > 120 OR v_clean_ref ~ '[<>]') THEN
    RAISE EXCEPTION 'Invalid payment reference';
  END IF;

  IF p_e2ee_payload IS NOT NULL AND length(p_e2ee_payload::text) > 8192 THEN
    RAISE EXCEPTION 'Invalid encrypted payload';
  END IF;

  v_enc_key := private_security.get_key('pii_enc_key');
  v_hmac_key := private_security.get_key('txn_hmac_key');

  v_hmac_input := p_order_id::text || '|' || v_invoice || '|' || v_grand_total::text || '|' || p_method || '|' || to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  v_hmac := encode(hmac(v_hmac_input::bytea, v_hmac_key::bytea, 'sha256'), 'hex');

  INSERT INTO payment_transactions (
    order_id, invoice_number, amount_enc, method_enc, reference_enc,
    e2ee_payload, integrity_hmac, recorded_by, created_at
  )
  VALUES (
    p_order_id,
    v_invoice,
    pgp_sym_encrypt(v_grand_total::text, v_enc_key, 'cipher-algo=aes256'),
    pgp_sym_encrypt(p_method, v_enc_key, 'cipher-algo=aes256'),
    CASE WHEN v_clean_ref IS NOT NULL
      THEN pgp_sym_encrypt(v_clean_ref, v_enc_key, 'cipher-algo=aes256')
      ELSE NULL
    END,
    p_e2ee_payload,
    v_hmac,
    auth.uid(),
    v_now
  );

  UPDATE orders
    SET payment_status = 'paid', payment_method = p_method
    WHERE id = p_order_id;

END;
$$;

CREATE OR REPLACE FUNCTION get_chef_kitchen_state(p_served_limit int DEFAULT 40)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_peak_limit int;
  v_active_count int;
  v_is_peak boolean;
  v_active_orders jsonb;
  v_served_orders jsonb;
  v_safe_limit int;
  v_is_admin boolean;
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  v_is_admin := is_admin();
  v_safe_limit := LEAST(GREATEST(COALESCE(p_served_limit, 40), 1), 200);

  SELECT COALESCE((SELECT peak_order_limit FROM kitchen_settings WHERE id = 1), 10)
  INTO v_peak_limit;

  SELECT count(*)::int INTO v_active_count
  FROM orders
  WHERE status IN ('received', 'preparing', 'ready');

  v_is_peak := v_active_count >= v_peak_limit;

  WITH active AS (
    SELECT
      o.id, o.table_id, o.customer_name, o.status, o.subtotal, o.gst, o.grand_total,
      o.special_instructions,
      CASE WHEN v_is_admin THEN o.payment_method ELSE NULL END AS payment_method,
      o.payment_status, o.invoice_number, o.item_count, o.queue_number,
      o.created_at, o.updated_at, o.completed_at,
      row_number() OVER (ORDER BY o.queue_number ASC)::int AS fifo_rank,
      COALESCE(
        (
          SELECT jsonb_agg(to_jsonb(oi) ORDER BY oi.id)
          FROM order_items oi
          WHERE oi.order_id = o.id
        ),
        '[]'::jsonb
      ) AS items
    FROM orders o
    WHERE o.status IN ('received', 'preparing', 'ready')
    ORDER BY o.queue_number ASC
    LIMIT 600
  )
  SELECT COALESCE(
    jsonb_agg(
      to_jsonb(active)
      ORDER BY CASE WHEN v_is_peak THEN active.queue_number ELSE -active.queue_number END ASC
    ),
    '[]'::jsonb
  )
  INTO v_active_orders
  FROM active;

  WITH served AS (
    SELECT
      o.id, o.table_id, o.customer_name, o.status, o.subtotal, o.gst, o.grand_total,
      o.special_instructions,
      CASE WHEN v_is_admin THEN o.payment_method ELSE NULL END AS payment_method,
      o.payment_status, o.invoice_number, o.item_count, o.queue_number,
      o.created_at, o.updated_at, o.completed_at,
      NULL::int AS fifo_rank,
      COALESCE(
        (
          SELECT jsonb_agg(to_jsonb(oi) ORDER BY oi.id)
          FROM order_items oi
          WHERE oi.order_id = o.id
        ),
        '[]'::jsonb
      ) AS items
    FROM orders o
    WHERE o.status = 'served'
    ORDER BY (o.completed_at IS NULL) DESC, (o.payment_status <> 'paid') DESC, o.updated_at DESC
    LIMIT v_safe_limit
  )
  SELECT COALESCE(
    jsonb_agg(to_jsonb(served) ORDER BY served.updated_at DESC),
    '[]'::jsonb
  )
  INTO v_served_orders
  FROM served;

  RETURN jsonb_build_object(
    'peak_limit', v_peak_limit,
    'active_count', v_active_count,
    'is_peak', v_is_peak,
    'active_orders', v_active_orders,
    'served_orders', v_served_orders
  );
END;
$$;


-- Clear the reservation on authorized cancellation before the legacy table update.
CREATE FUNCTION private_security.clear_cancelled_hold()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  DELETE FROM private_security.table_holds WHERE order_id=NEW.id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private_security.clear_cancelled_hold() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER clear_cancelled_hold AFTER UPDATE OF status ON public.orders
FOR EACH ROW WHEN (NEW.status='cancelled' AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION private_security.clear_cancelled_hold();

CREATE FUNCTION private_security.prevent_releasing_held_table()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM private_security.table_holds WHERE table_id=NEW.id) THEN
    RAISE EXCEPTION 'Table has an active booking';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private_security.prevent_releasing_held_table() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER prevent_releasing_held_table BEFORE UPDATE OF status ON public.tables
FOR EACH ROW WHEN (NEW.status='available' AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION private_security.prevent_releasing_held_table();

CREATE FUNCTION private_security.guard_expired_gateway_reservation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM private_security.table_holds WHERE order_id=NEW.order_id
    AND confirmed_at IS NULL AND expires_at<=statement_timestamp()) THEN
    RAISE EXCEPTION 'The table hold has expired' USING ERRCODE='PT409';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private_security.guard_expired_gateway_reservation() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_expired_gateway_reservation BEFORE INSERT ON public.razorpay_attempts
FOR EACH ROW EXECUTE FUNCTION private_security.guard_expired_gateway_reservation();

CREATE FUNCTION private_security.guard_expired_cash_payment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM private_security.table_holds WHERE order_id=NEW.id
    AND confirmed_at IS NULL AND expires_at<=statement_timestamp()) THEN
    RAISE EXCEPTION 'The table hold has expired' USING ERRCODE='PT409';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private_security.guard_expired_cash_payment() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_expired_cash_payment BEFORE UPDATE OF payment_status ON public.orders
FOR EACH ROW WHEN (NEW.payment_method='cash' AND NEW.payment_status='paid' AND OLD.payment_status<>'paid')
EXECUTE FUNCTION private_security.guard_expired_cash_payment();
