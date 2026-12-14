-- UPI + Cash Payment Support & Admin Cash Confirmation

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'upi'
    CHECK (payment_method IN ('upi', 'cash', 'online')),
  ADD COLUMN IF NOT EXISTS payment_reference text,
  ADD COLUMN IF NOT EXISTS cash_confirmed_by uuid,
  ADD COLUMN IF NOT EXISTS cash_confirmed_at timestamptz;

-- Customer selects Cash at Counter (sets payment_method = 'cash', keeps payment_status = 'pending')
CREATE OR REPLACE FUNCTION public.select_cash_payment(
  p_order_id uuid,
  p_access_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_order.payment_status = 'paid' THEN
    RAISE EXCEPTION 'Order is already paid' USING ERRCODE = 'PT409';
  END IF;

  UPDATE public.orders
  SET
    payment_method = 'cash',
    payment_status = 'pending',
    payment_reference = COALESCE(payment_reference, 'CASH-' || upper(substr(id::text, 1, 8)))
  WHERE id = p_order_id
  RETURNING * INTO v_order;

  RETURN jsonb_build_object(
    'id', v_order.id,
    'payment_method', v_order.payment_method,
    'payment_status', v_order.payment_status,
    'payment_reference', v_order.payment_reference
  );
END;
$$;

REVOKE ALL ON FUNCTION public.select_cash_payment(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.select_cash_payment(uuid, text) TO anon, authenticated;

-- Admin confirms Cash Received (atomic, prevents duplicate payments)
CREATE OR REPLACE FUNCTION public.confirm_cash_payment(
  p_order_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_order.payment_status = 'paid' THEN
    RAISE EXCEPTION 'Order is already paid' USING ERRCODE = 'PT409';
  END IF;

  UPDATE public.orders
  SET
    payment_method = 'cash',
    payment_status = 'paid',
    payment_reference = COALESCE(payment_reference, 'CASH-' || upper(substr(id::text, 1, 8))),
    cash_confirmed_by = auth.uid(),
    cash_confirmed_at = now()
  WHERE id = p_order_id
  RETURNING * INTO v_order;

  RETURN jsonb_build_object(
    'id', v_order.id,
    'payment_status', v_order.payment_status,
    'payment_method', v_order.payment_method,
    'payment_reference', v_order.payment_reference,
    'cash_confirmed_by', v_order.cash_confirmed_by,
    'cash_confirmed_at', v_order.cash_confirmed_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_cash_payment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_cash_payment(uuid) TO authenticated;
