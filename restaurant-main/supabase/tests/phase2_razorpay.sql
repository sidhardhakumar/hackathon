-- Transactional SQL fixtures only. Use a disposable database.
BEGIN;
SET LOCAL search_path = public, extensions;
DO $$
DECLARE
  v_id uuid;
  v_token text := repeat('a', 64);
  v_attempt jsonb;
  v_retry jsonb;
  v_result text;
BEGIN
  INSERT INTO public.orders (table_id, customer_name, subtotal, gst, grand_total, invoice_number, access_token_hash)
  VALUES (1, 'DEMO', 100, 5, 105, 'DEMO-PAYMENT-TEST',
    encode(digest(v_token::bytea, 'sha256'), 'hex'))
  RETURNING id INTO v_id;

  BEGIN
    PERFORM public.reserve_razorpay_order(v_id, repeat('b', 64));
    RAISE EXCEPTION 'Invalid token was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  v_attempt := public.reserve_razorpay_order(v_id, v_token);
  v_retry := public.reserve_razorpay_order(v_id, v_token);
  IF (v_attempt->>'amount')::bigint <> 10500 OR v_attempt->>'receipt' <> v_retry->>'receipt'
    OR NOT (v_attempt->>'created')::boolean OR (v_retry->>'created')::boolean THEN
    RAISE EXCEPTION 'Reservation did not preserve DB amount and retry key';
  END IF;
  PERFORM public.link_razorpay_order((v_attempt->>'receipt')::uuid, 'order_DemoTest001');

  BEGIN
    PERFORM public.reconcile_razorpay_payment('order_DemoTest001', 'pay_DemoTest001', 1, 0, 'paid');
    RAISE EXCEPTION 'Amount tampering accepted' USING ERRCODE = 'XX000';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;

  v_result := public.reconcile_razorpay_payment('order_DemoTest001', 'pay_DemoFailed', 10500, 0, 'failed', 'demo-failed');
  IF v_result <> 'failed' THEN RAISE EXCEPTION 'Failed state missing'; END IF;

  v_result := public.reconcile_razorpay_payment('order_DemoTest001', 'pay_DemoTest001', 10500, 0, 'paid', 'demo-capture');
  PERFORM public.reconcile_razorpay_payment('order_DemoTest001', 'pay_DemoTest001', 10500, 0, 'paid', 'demo-capture');
  PERFORM public.reconcile_razorpay_payment('order_DemoTest001', 'pay_DemoTest001', 10500, 0, 'paid');
  IF v_result <> 'paid' OR (SELECT count(*) FROM public.payment_transactions WHERE order_id = v_id) <> 1
    OR (SELECT payment_status FROM public.orders WHERE id = v_id) <> 'paid' THEN
    RAISE EXCEPTION 'Capture failed or created duplicate transactions';
  END IF;
  PERFORM public.reconcile_razorpay_payment('order_DemoTest001', 'pay_DemoTest001', 10500, 500, 'paid', 'demo-part-refund');
  PERFORM public.reconcile_razorpay_payment('order_DemoTest001', 'pay_DemoTest001', 10500, 10500, 'paid', 'demo-refund');
  PERFORM public.reconcile_razorpay_payment('order_DemoTest001', 'pay_DemoTest001', 10500, 0, 'paid');
  IF (SELECT payment_status FROM public.orders WHERE id = v_id) <> 'refunded'
    OR (SELECT refunded_paise FROM public.razorpay_attempts WHERE order_id = v_id) <> 10500 THEN
    RAISE EXCEPTION 'Refund state missing or stale capture regressed state';
  END IF;
END;
$$;
SET LOCAL ROLE anon;
DO $$
BEGIN
  IF has_function_privilege('public.reserve_razorpay_order(uuid,text,uuid)', 'EXECUTE')
    OR has_function_privilege('public.link_razorpay_order(uuid,text)', 'EXECUTE')
    OR has_function_privilege('public.reconcile_razorpay_payment(text,text,bigint,bigint,text,text)', 'EXECUTE')
    OR has_table_privilege('public.razorpay_attempts', 'SELECT') THEN
    RAISE EXCEPTION 'Anonymous gateway privileges';
  END IF;
END;
$$;
ROLLBACK;
