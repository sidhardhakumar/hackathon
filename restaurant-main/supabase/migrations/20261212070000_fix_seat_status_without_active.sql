-- Fix get_table_seat_status and get_admin_seat_bookings without non-existent active/checked_in_at columns

CREATE OR REPLACE FUNCTION public.get_table_seat_status(p_table_id integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total int;
  v_approved int[];
  v_pending int[];
  v_occupied int[];
BEGIN
  SELECT seats INTO v_total FROM public.tables WHERE id = p_table_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'total_seats', 4,
      'occupied_seats', '[]'::jsonb,
      'approved_seats', '[]'::jsonb,
      'pending_seats', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), '{}')
  INTO v_approved
  FROM public.checkins c, LATERAL unnest(c.selected_seats) AS s
  WHERE c.table_id = p_table_id
    AND c.payment_status = 'approved'
    AND c.booking_status <> 'rejected';

  SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), '{}')
  INTO v_pending
  FROM public.checkins c, LATERAL unnest(c.selected_seats) AS s
  WHERE c.table_id = p_table_id
    AND c.payment_status = 'pending'
    AND c.booking_status <> 'rejected'
    AND NOT (s = ANY(v_approved));

  SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), '{}')
  INTO v_occupied
  FROM unnest(v_approved || v_pending) AS s;

  RETURN jsonb_build_object(
    'total_seats', v_total,
    'occupied_seats', to_jsonb(v_occupied),
    'approved_seats', to_jsonb(v_approved),
    'pending_seats', to_jsonb(v_pending)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_table_seat_status(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_table_seat_status(integer) TO anon, authenticated;

DROP FUNCTION IF EXISTS public.get_admin_seat_bookings();
CREATE OR REPLACE FUNCTION public.get_admin_seat_bookings()
RETURNS TABLE (
  id uuid,
  table_id int,
  customer_name text,
  mobile text,
  selected_seats int[],
  payment_status text,
  booking_status text,
  active boolean,
  checked_in_at timestamptz,
  reviewed_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    c.id,
    c.table_id,
    c.customer_name,
    c.mobile,
    c.selected_seats,
    c.payment_status,
    c.booking_status,
    (c.booking_status <> 'rejected') AS active,
    c.created_at AS checked_in_at,
    c.reviewed_at
  FROM public.checkins c
  ORDER BY c.created_at DESC
  LIMIT 100;
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_seat_bookings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_seat_bookings() TO authenticated;

-- Fix admin_review_booking_payment without non-existent active column
CREATE OR REPLACE FUNCTION public.admin_review_booking_payment(
  p_booking_id uuid,
  p_decision text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.checkins%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin access required' USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid decision: must be approved or rejected' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
  FROM public.checkins
  WHERE id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.checkins
  SET
    payment_status = p_decision,
    booking_status = CASE WHEN p_decision = 'approved' THEN 'confirmed' ELSE 'rejected' END,
    reviewed_at = now(),
    reviewed_by = auth.uid()
  WHERE id = p_booking_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'table_id', v_row.table_id,
    'payment_status', v_row.payment_status,
    'booking_status', v_row.booking_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_booking_payment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_booking_payment(uuid, text) TO authenticated;

-- Admin RPC: release all seats on a table when marked Available
CREATE OR REPLACE FUNCTION public.admin_release_table_seats(p_table_id integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin access required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.checkins
  SET booking_status = 'rejected'
  WHERE table_id = p_table_id
    AND booking_status <> 'rejected';
END;
$$;

REVOKE ALL ON FUNCTION public.admin_release_table_seats(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_release_table_seats(integer) TO authenticated;
