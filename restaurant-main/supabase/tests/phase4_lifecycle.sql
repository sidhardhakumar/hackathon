BEGIN;
SET LOCAL search_path = public, extensions;
INSERT INTO auth.users(id) VALUES ('00000000-0000-4000-a000-000000000001');
INSERT INTO public.staff(user_id,role) VALUES ('00000000-0000-4000-a000-000000000001','chef');
DO $$
DECLARE
  v_order uuid;
  v_hold text;
  v_result jsonb;
  v_item uuid;
BEGIN
  v_hold := public.check_in_customer(1,'DEMO','0000000000',NULL,NULL,ARRAY[1])->>'hold_token';
  SELECT id INTO v_item FROM public.menu_items WHERE is_available LIMIT 1;
  v_result := public.place_order_secure(1,'DEMO','',jsonb_build_array(
    jsonb_build_object('menu_item_id',v_item,'quantity',1)),v_hold);
  v_order := (v_result->>'order_id')::uuid;
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-a000-000000000001',true);
  BEGIN
    PERFORM public.complete_order(v_order);
    RAISE EXCEPTION 'Unserved order completed' USING ERRCODE='XX000';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  PERFORM public.advance_order_status(v_order);
  PERFORM public.advance_order_status(v_order);
  PERFORM public.advance_order_status(v_order);
  BEGIN
    PERFORM public.complete_order(v_order);
    RAISE EXCEPTION 'Unpaid order completed' USING ERRCODE='XX000';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  PERFORM public.pay_order(v_order,'cash');
  IF (SELECT status FROM public.tables WHERE id=1) <> 'waiting_bill' THEN
    RAISE EXCEPTION 'Payment should not release a table before Done';
  END IF;
  PERFORM public.complete_order(v_order);
  IF (SELECT status FROM public.tables WHERE id=1) <> 'available'
    OR jsonb_array_length(public.get_order_history(v_order,v_result->>'access_token'))<>5 THEN
    RAISE EXCEPTION 'Done or order history incorrect';
  END IF;
END;
$$;
ROLLBACK;
