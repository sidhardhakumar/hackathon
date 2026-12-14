CREATE TABLE public.bill_splits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 12),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  UNIQUE (order_id, position),
  UNIQUE (order_id, id)
);

CREATE TABLE public.bill_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  split_id uuid,
  source text NOT NULL CHECK (source IN ('cash','razorpay','historical')),
  allocation_key text NOT NULL UNIQUE,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  refunded_paise bigint NOT NULL DEFAULT 0 CHECK (refunded_paise BETWEEN 0 AND amount_paise),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (order_id, split_id) REFERENCES public.bill_splits (order_id, id)
);
CREATE INDEX bill_payments_order_idx ON public.bill_payments (order_id, split_id);
ALTER TABLE public.bill_splits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bill_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bill_splits, public.bill_payments FROM PUBLIC, anon, authenticated;

ALTER TABLE public.razorpay_attempts DROP CONSTRAINT razorpay_attempts_pkey;
ALTER TABLE public.razorpay_attempts ADD PRIMARY KEY (idempotency_key);
ALTER TABLE public.razorpay_attempts DROP CONSTRAINT razorpay_attempts_idempotency_key_key;
ALTER TABLE public.razorpay_attempts ADD COLUMN split_id uuid,
  ADD FOREIGN KEY (order_id, split_id) REFERENCES public.bill_splits(order_id, id);
CREATE UNIQUE INDEX razorpay_whole_order_attempt ON public.razorpay_attempts(order_id) WHERE split_id IS NULL;
CREATE UNIQUE INDEX razorpay_split_attempt ON public.razorpay_attempts(split_id) WHERE split_id IS NOT NULL;
CREATE INDEX razorpay_attempts_order_idx ON public.razorpay_attempts(order_id);

ALTER TABLE public.orders DROP CONSTRAINT orders_payment_status_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_payment_status_check
  CHECK (payment_status IN ('pending','partially_paid','paid','refunded'));

-- Preserve historical paid bills and any captures made before this migration.
INSERT INTO public.bill_payments (order_id, source, allocation_key, amount_paise, refunded_paise)
SELECT order_id, 'razorpay', gateway_payment_id, amount_paise, refunded_paise
FROM public.razorpay_attempts WHERE gateway_payment_id IS NOT NULL;

INSERT INTO public.bill_payments (order_id, source, allocation_key, amount_paise)
SELECT id, 'historical', 'historical:' || id, (grand_total * 100)::bigint
FROM public.orders AS o
WHERE payment_status = 'paid' AND grand_total > 0
AND NOT EXISTS (SELECT 1 FROM public.bill_payments AS p WHERE p.order_id = o.id);

CREATE FUNCTION private_security.has_bill_token(p_order_id uuid, p_token text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, extensions, public
AS $$
  SELECT CASE WHEN p_token ~ '^[a-f0-9]{64}$' THEN EXISTS (
    SELECT 1 FROM public.orders WHERE id = p_order_id
    AND access_token_hash = encode(digest(p_token::bytea, 'sha256'), 'hex')
  ) ELSE false END
$$;
REVOKE ALL ON FUNCTION private_security.has_bill_token(uuid,text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_bill_allocation(p_order_id uuid, p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  v_total bigint;
  v_collected bigint;
  v_splits jsonb;
BEGIN
  IF NOT (private_security.has_bill_token(p_order_id, p_token) OR public.is_staff()) THEN
    RAISE EXCEPTION 'Bill unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT (grand_total * 100)::bigint INTO v_total FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bill unavailable'; END IF;

  SELECT coalesce(sum(amount_paise - refunded_paise),0) INTO v_collected
  FROM public.bill_payments WHERE order_id = p_order_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'position', s.position, 'amount', s.amount_paise,
    'paid', coalesce(p.paid,0), 'refunded', coalesce(p.refunded,0)
  ) ORDER BY s.position), '[]'::jsonb)
  INTO v_splits
  FROM public.bill_splits AS s
  LEFT JOIN LATERAL (
    SELECT sum(amount_paise - refunded_paise) AS paid, sum(refunded_paise) AS refunded
    FROM public.bill_payments WHERE split_id = s.id
  ) AS p ON true
  WHERE s.order_id = p_order_id;

  RETURN jsonb_build_object('total', v_total, 'paid', v_collected,
    'remaining', greatest(0, v_total - v_collected), 'splits', v_splits,
    'status', CASE WHEN v_collected=v_total THEN 'paid' WHEN v_collected>0 THEN 'partially_paid' ELSE 'unpaid' END);
END;
$$;

CREATE FUNCTION public.create_bill_splits(
  p_order_id uuid, p_token text, p_count integer, p_custom_amounts bigint[] DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_total bigint;
  v_amounts bigint[];
  v_existing bigint[];
BEGIN
  IF NOT private_security.has_bill_token(p_order_id, p_token) THEN
    RAISE EXCEPTION 'Bill unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR v_order.status = 'cancelled' OR p_count IS NULL OR p_count NOT BETWEEN 2 AND 12 THEN
    RAISE EXCEPTION 'Invalid split';
  END IF;
  v_total := (v_order.grand_total * 100)::bigint;
  IF p_custom_amounts IS NULL THEN
    SELECT array_agg(v_total / p_count + CASE WHEN i <= mod(v_total, p_count) THEN 1 ELSE 0 END ORDER BY i)
    INTO v_amounts FROM generate_series(1,p_count) AS i;
  ELSE
    SELECT array_agg(amount ORDER BY i) INTO v_amounts
    FROM unnest(p_custom_amounts) WITH ORDINALITY AS a(amount,i);
  END IF;
  IF cardinality(v_amounts) IS DISTINCT FROM p_count OR EXISTS (
    SELECT 1 FROM unnest(v_amounts) AS a(amount) WHERE amount IS NULL OR amount <= 0
  ) OR (SELECT sum(amount) FROM unnest(v_amounts) AS a(amount)) IS DISTINCT FROM v_total THEN
    RAISE EXCEPTION 'Split amounts must equal the total';
  END IF;
  SELECT array_agg(amount_paise ORDER BY position) INTO v_existing
  FROM public.bill_splits WHERE order_id = p_order_id;
  IF v_existing = v_amounts THEN
    RETURN public.get_bill_allocation(p_order_id, p_token);
  END IF;
  IF v_existing IS NOT NULL OR v_order.payment_status <> 'pending'
    OR EXISTS (SELECT 1 FROM public.razorpay_attempts WHERE order_id = p_order_id) THEN
    RAISE EXCEPTION 'Payment or a split already exists';
  END IF;
  INSERT INTO public.bill_splits (order_id, position, amount_paise)
  SELECT p_order_id, i, amount FROM unnest(v_amounts) WITH ORDINALITY AS a(amount,i);
  UPDATE public.orders SET updated_at=now() WHERE id=p_order_id;
  RETURN public.get_bill_allocation(p_order_id, p_token);
END;
$$;

REVOKE ALL ON FUNCTION public.get_bill_allocation(uuid,text),
  public.create_bill_splits(uuid,text,integer,bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_bill_allocation(uuid,text),
  public.create_bill_splits(uuid,text,integer,bigint[]) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.pay_order(
  p_order_id uuid, p_method text, p_reference text DEFAULT NULL,
  p_e2ee_payload jsonb DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  IF p_method IS DISTINCT FROM 'cash' THEN
    RAISE EXCEPTION 'Only cash can be recorded manually';
  END IF;
  PERFORM 1 FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.razorpay_attempts WHERE order_id = p_order_id)
    OR EXISTS (SELECT 1 FROM public.bill_splits WHERE order_id = p_order_id) THEN
    RAISE EXCEPTION 'Use the existing payment or split';
  END IF;
  PERFORM public.record_staff_payment(p_order_id, p_method, p_reference, p_e2ee_payload);
  INSERT INTO public.bill_payments (order_id, source, allocation_key, amount_paise)
  SELECT id, 'cash', 'cash:' || id, (grand_total * 100)::bigint FROM public.orders
  WHERE id = p_order_id AND grand_total > 0;
END;
$$;

DROP FUNCTION public.reserve_razorpay_order(uuid,text);
CREATE FUNCTION public.reserve_razorpay_order(p_order_id uuid, p_token text, p_split_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_attempt public.razorpay_attempts%ROWTYPE;
  v_amount bigint;
  v_created boolean := false;
BEGIN
  IF NOT private_security.has_bill_token(p_order_id, p_token) THEN
    RAISE EXCEPTION 'Order unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR v_order.status = 'cancelled'
      OR v_order.payment_status NOT IN ('pending','partially_paid') THEN
    RAISE EXCEPTION 'Order unavailable' USING ERRCODE = '42501';
  END IF;
  IF p_split_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.bill_splits WHERE order_id = p_order_id) THEN
      RAISE EXCEPTION 'Select a bill split';
    END IF;
    v_amount := (v_order.grand_total * 100)::bigint;
  ELSE
    SELECT amount_paise INTO v_amount FROM public.bill_splits
    WHERE order_id = p_order_id AND id = p_split_id;
  END IF;

  SELECT * INTO v_attempt FROM public.razorpay_attempts
  WHERE order_id = p_order_id AND split_id IS NOT DISTINCT FROM p_split_id;
  IF FOUND AND v_attempt.state IN ('paid','refunded') THEN
    RAISE EXCEPTION 'Split already settled';
  END IF;
  IF NOT FOUND THEN
    IF v_amount IS NULL OR v_amount <= 0 THEN RAISE EXCEPTION 'Invalid split amount'; END IF;
    INSERT INTO public.razorpay_attempts (order_id, split_id, amount_paise)
    VALUES (p_order_id, p_split_id, v_amount) RETURNING * INTO v_attempt;
    v_created := true;
  END IF;

  RETURN jsonb_build_object('created', v_created, 'receipt', v_attempt.idempotency_key,
    'amount', v_attempt.amount_paise, 'gateway_order_id', v_attempt.gateway_order_id);
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_razorpay_order(uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_razorpay_order(uuid,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.reconcile_razorpay_payment(
  p_gateway_order text, p_gateway_payment text, p_amount bigint,
  p_refunded bigint, p_state text, p_event_id text DEFAULT NULL
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, extensions, public
AS $$
DECLARE
  v_attempt public.razorpay_attempts%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_now timestamptz := now();
  v_hmac_input text;
  v_refunded bigint;
  v_collected bigint;
  v_total bigint;
  v_has_refunds boolean;
BEGIN
  SELECT o.* INTO v_order
  FROM public.orders AS o JOIN public.razorpay_attempts AS a ON a.order_id = o.id
  WHERE a.gateway_order_id = p_gateway_order FOR UPDATE OF o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Gateway order unavailable'; END IF;

  SELECT * INTO v_attempt FROM public.razorpay_attempts WHERE gateway_order_id = p_gateway_order;
  IF p_amount IS DISTINCT FROM v_attempt.amount_paise OR p_refunded IS NULL
    OR p_refunded NOT BETWEEN 0 AND p_amount OR p_gateway_payment IS NULL
    OR p_gateway_payment !~ '^pay_[A-Za-z0-9]{1,40}$'
    OR p_state IS NULL OR p_state NOT IN ('failed','paid') THEN
    RAISE EXCEPTION 'Gateway payment mismatch';
  END IF;

  IF p_event_id IS NOT NULL THEN
    INSERT INTO public.razorpay_events (event_id) VALUES (p_event_id) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_attempt.state; END IF;
  END IF;
  IF p_state = 'failed' THEN
    UPDATE public.razorpay_attempts SET state = 'failed'
    WHERE gateway_order_id = p_gateway_order AND state = 'pending';
    RETURN CASE WHEN v_attempt.state = 'pending' THEN 'failed' ELSE v_attempt.state END;
  END IF;
  IF v_attempt.gateway_payment_id IS NOT NULL
    AND v_attempt.gateway_payment_id <> p_gateway_payment THEN
    RAISE EXCEPTION 'Different payment already recorded';
  END IF;
  IF v_order.status = 'cancelled'
    OR (v_attempt.gateway_payment_id IS NULL AND v_order.payment_status NOT IN ('pending','partially_paid')) THEN
    RAISE EXCEPTION 'Payment requires operator reconciliation';
  END IF;

  v_refunded := greatest(v_attempt.refunded_paise, p_refunded);
  v_total := (v_order.grand_total * 100)::bigint;
  IF v_attempt.gateway_payment_id IS NULL THEN
    SELECT coalesce(sum(amount_paise - refunded_paise),0) INTO v_collected
    FROM public.bill_payments WHERE order_id = v_order.id;
    IF v_collected + p_amount > v_total THEN
      RAISE EXCEPTION 'Payment exceeds outstanding bill amount';
    END IF;
    INSERT INTO public.bill_payments (
      order_id, split_id, source, allocation_key, amount_paise, refunded_paise
    ) VALUES (v_order.id, v_attempt.split_id, 'razorpay', p_gateway_payment, p_amount, v_refunded);
    v_hmac_input := v_order.id::text || '|' || v_order.invoice_number || '|'
      || (p_amount::numeric / 100)::numeric(10,2)::text || '|razorpay|'
      || to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
    INSERT INTO public.payment_transactions (
      order_id, invoice_number, amount_enc, method_enc, integrity_hmac, created_at
    ) VALUES (
      v_order.id, v_order.invoice_number,
      pgp_sym_encrypt((p_amount::numeric / 100)::numeric(10,2)::text, private_security.get_key('pii_enc_key'), 'cipher-algo=aes256'),
      pgp_sym_encrypt('razorpay', private_security.get_key('pii_enc_key'), 'cipher-algo=aes256'),
      encode(hmac(v_hmac_input::bytea, private_security.get_key('txn_hmac_key')::bytea, 'sha256'), 'hex'),
      v_now
    );
  ELSE
    UPDATE public.bill_payments SET refunded_paise = v_refunded
    WHERE order_id = v_order.id AND allocation_key = p_gateway_payment;
  END IF;

  UPDATE public.razorpay_attempts
  SET gateway_payment_id = p_gateway_payment, refunded_paise = v_refunded,
      state = CASE WHEN v_refunded = p_amount THEN 'refunded' ELSE 'paid' END
  WHERE gateway_order_id = p_gateway_order;
  SELECT coalesce(sum(amount_paise - refunded_paise),0), coalesce(bool_or(refunded_paise > 0),false)
  INTO v_collected, v_has_refunds FROM public.bill_payments WHERE order_id = v_order.id;

  UPDATE public.orders SET payment_method = 'razorpay',
    payment_status = CASE WHEN v_collected = v_total THEN 'paid'
      WHEN v_collected > 0 THEN 'partially_paid'
      WHEN v_has_refunds THEN 'refunded'
      ELSE 'pending' END
  WHERE id = v_order.id;
  RETURN CASE WHEN v_refunded = p_amount THEN 'refunded' ELSE 'paid' END;
END;
$$;

