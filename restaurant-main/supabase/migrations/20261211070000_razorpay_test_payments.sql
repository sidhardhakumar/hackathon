-- Gateway order creation is reserved in Postgres before making a remote call.
-- A remote timeout leaves the reservation intact for operator reconciliation.
CREATE TABLE public.razorpay_attempts (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  gateway_order_id text UNIQUE CHECK (gateway_order_id ~ '^order_[A-Za-z0-9]{1,40}$'),
  gateway_payment_id text UNIQUE CHECK (gateway_payment_id ~ '^pay_[A-Za-z0-9]{1,40}$'),
  refunded_paise bigint NOT NULL DEFAULT 0 CHECK (refunded_paise BETWEEN 0 AND amount_paise),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','paid','failed','refunded')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.razorpay_events (
  event_id text PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 128),
  received_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.razorpay_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.razorpay_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.razorpay_attempts, public.razorpay_events FROM PUBLIC, anon, authenticated;

ALTER TABLE public.orders DROP CONSTRAINT orders_payment_status_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_payment_status_check
  CHECK (payment_status IN ('pending','paid','refunded'));

ALTER FUNCTION public.pay_order(uuid,text,text,jsonb) RENAME TO record_staff_payment;
REVOKE ALL ON FUNCTION public.record_staff_payment(uuid,text,text,jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.pay_order(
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
  IF EXISTS (SELECT 1 FROM public.razorpay_attempts WHERE order_id = p_order_id) THEN
    RAISE EXCEPTION 'Order has an online payment reservation';
  END IF;
  PERFORM public.record_staff_payment(p_order_id, p_method, p_reference, p_e2ee_payload);
END;
$$;
REVOKE ALL ON FUNCTION public.pay_order(uuid,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pay_order(uuid,text,text,jsonb) TO authenticated;

CREATE FUNCTION public.reserve_razorpay_order(p_order_id uuid, p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, extensions, public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_attempt public.razorpay_attempts%ROWTYPE;
  v_created boolean := false;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Order unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_order FROM public.orders
  WHERE id = p_order_id AND access_token_hash = encode(digest(p_token::bytea, 'sha256'), 'hex')
  FOR UPDATE;
  IF NOT FOUND OR v_order.status = 'cancelled' OR v_order.payment_status <> 'pending'
      OR v_order.grand_total <= 0 THEN
    RAISE EXCEPTION 'Order unavailable' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.razorpay_attempts (order_id, amount_paise)
  VALUES (p_order_id, (v_order.grand_total * 100)::bigint)
  ON CONFLICT (order_id) DO NOTHING RETURNING * INTO v_attempt;
  IF FOUND THEN
    v_created := true;
  ELSE
    SELECT * INTO v_attempt FROM public.razorpay_attempts WHERE order_id = p_order_id;
  END IF;

  RETURN jsonb_build_object(
    'created', v_created, 'receipt', v_attempt.idempotency_key,
    'amount', v_attempt.amount_paise, 'gateway_order_id', v_attempt.gateway_order_id
  );
END;
$$;

CREATE FUNCTION public.link_razorpay_order(p_receipt uuid, p_gateway_order text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.razorpay_attempts SET gateway_order_id = p_gateway_order
  WHERE idempotency_key = p_receipt AND p_gateway_order IS NOT NULL
    AND (gateway_order_id IS NULL OR gateway_order_id = p_gateway_order);
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment reservation unavailable'; END IF;
END;
$$;

CREATE FUNCTION public.reconcile_razorpay_payment(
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
BEGIN
  SELECT o.* INTO v_order
  FROM public.orders AS o JOIN public.razorpay_attempts AS a ON a.order_id = o.id
  WHERE a.gateway_order_id = p_gateway_order FOR UPDATE OF o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Gateway order unavailable'; END IF;

  SELECT * INTO v_attempt FROM public.razorpay_attempts WHERE order_id = v_order.id;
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
    WHERE order_id = v_order.id AND state = 'pending';
    RETURN CASE WHEN v_attempt.state = 'pending' THEN 'failed' ELSE v_attempt.state END;
  END IF;
  IF v_attempt.gateway_payment_id IS NOT NULL
    AND v_attempt.gateway_payment_id <> p_gateway_payment THEN
    RAISE EXCEPTION 'Different payment already recorded';
  END IF;
  IF v_order.status = 'cancelled'
    OR (v_attempt.gateway_payment_id IS NULL AND v_order.payment_status <> 'pending') THEN
    RAISE EXCEPTION 'Payment requires operator reconciliation';
  END IF;

  v_refunded := greatest(v_attempt.refunded_paise, p_refunded);
  IF v_attempt.gateway_payment_id IS NULL THEN
    v_hmac_input := v_order.id::text || '|' || v_order.invoice_number || '|'
      || v_order.grand_total::text || '|razorpay|'
      || to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
    INSERT INTO public.payment_transactions (
      order_id, invoice_number, amount_enc, method_enc, integrity_hmac, created_at
    ) VALUES (
      v_order.id, v_order.invoice_number,
      pgp_sym_encrypt(v_order.grand_total::text, private_security.get_key('pii_enc_key'), 'cipher-algo=aes256'),
      pgp_sym_encrypt('razorpay', private_security.get_key('pii_enc_key'), 'cipher-algo=aes256'),
      encode(hmac(v_hmac_input::bytea, private_security.get_key('txn_hmac_key')::bytea, 'sha256'), 'hex'),
      v_now
    );
  END IF;

  UPDATE public.razorpay_attempts
  SET gateway_payment_id = p_gateway_payment, refunded_paise = v_refunded,
      state = CASE WHEN v_refunded = p_amount THEN 'refunded' ELSE 'paid' END
  WHERE order_id = v_order.id;
  UPDATE public.orders SET payment_method = 'razorpay',
    payment_status = CASE WHEN v_refunded = p_amount THEN 'refunded' ELSE 'paid' END
  WHERE id = v_order.id;
  RETURN CASE WHEN v_refunded = p_amount THEN 'refunded' ELSE 'paid' END;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_razorpay_order(uuid,text),
  public.link_razorpay_order(uuid,text),
  public.reconcile_razorpay_payment(text,text,bigint,bigint,text,text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_razorpay_order(uuid,text),
  public.link_razorpay_order(uuid,text),
  public.reconcile_razorpay_payment(text,text,bigint,bigint,text,text)
TO service_role;

-- The order row lock acquired by UPDATE also serializes with gateway reservation.
CREATE FUNCTION private_security.guard_payment_cancellation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.payment_status IN ('paid','partially_paid') OR EXISTS (
    SELECT 1 FROM public.razorpay_attempts
    WHERE order_id = OLD.id AND state IN ('pending', 'failed')
  ) THEN
    RAISE EXCEPTION 'Payment must be reconciled before cancelling the order';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private_security.guard_payment_cancellation() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_payment_cancellation BEFORE UPDATE OF status ON public.orders
FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION private_security.guard_payment_cancellation();
