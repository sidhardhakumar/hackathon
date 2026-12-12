BEGIN;
SET LOCAL search_path = public, extensions;
DO $$
DECLARE
  v_order uuid;
  v_token text := repeat('a', 64);
  v_bill jsonb;
  v_split uuid;
  v_reservation jsonb;
  i integer;
BEGIN
  INSERT INTO public.orders (table_id, customer_name, subtotal, gst, grand_total, invoice_number, access_token_hash)
  VALUES (1, 'DEMO', 100, 5, 105, 'DEMO-SPLIT-TEST', encode(digest(v_token::bytea,'sha256'),'hex'))
  RETURNING id INTO v_order;

  BEGIN
    PERFORM public.create_bill_splits(v_order,v_token,2,ARRAY[5000,5000]::bigint[]);
    RAISE EXCEPTION 'Bad split sum accepted' USING ERRCODE = 'XX000';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;

  v_bill := public.create_bill_splits(v_order,v_token,2,ARRAY[5000,5500]::bigint[]);
  IF v_bill IS DISTINCT FROM public.create_bill_splits(v_order,v_token,2,ARRAY[5000,5500]::bigint[]) THEN
    RAISE EXCEPTION 'Split retry changed its identifiers';
  END IF;
  FOR i IN 0..1 LOOP
    v_split := (v_bill->'splits'->i->>'id')::uuid;
    v_reservation := public.reserve_razorpay_order(v_order,v_token,v_split);
    PERFORM public.link_razorpay_order((v_reservation->>'receipt')::uuid,'order_DemoSplit' || i);
    BEGIN
      PERFORM public.reconcile_razorpay_payment('order_DemoSplit'||i,'pay_DemoSplit'||i,10501,0,'paid');
      RAISE EXCEPTION 'Split overpayment accepted' USING ERRCODE = 'XX000';
    EXCEPTION WHEN raise_exception THEN NULL;
    END;
    PERFORM public.reconcile_razorpay_payment('order_DemoSplit'||i,'pay_DemoSplit'||i,
      (v_reservation->>'amount')::bigint,0,'paid');
    PERFORM public.reconcile_razorpay_payment('order_DemoSplit'||i,'pay_DemoSplit'||i,
      (v_reservation->>'amount')::bigint,0,'paid');
    IF i = 0 AND (
      (public.get_bill_allocation(v_order,v_token)->>'remaining')::bigint <> 5500
      OR (SELECT payment_status FROM public.orders WHERE id = v_order) <> 'partially_paid'
    ) THEN RAISE EXCEPTION 'Partial balance is incorrect'; END IF;
  END LOOP;
  IF (public.get_bill_allocation(v_order,v_token)->>'remaining')::bigint <> 0
    OR (SELECT payment_status FROM public.orders WHERE id = v_order) <> 'paid'
    OR (SELECT count(*) FROM public.bill_payments WHERE order_id = v_order) <> 2
  THEN RAISE EXCEPTION 'Final allocation is incorrect'; END IF;
END;
$$;
ROLLBACK;
