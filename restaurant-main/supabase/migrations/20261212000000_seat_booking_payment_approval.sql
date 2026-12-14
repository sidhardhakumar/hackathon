-- Real-time seat booking & admin payment approval
-- Maintains separate seat, booking, and payment statuses with atomic backend validation.

ALTER TABLE public.checkins
  ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'pending'
    CHECK (payment_status IN ('pending', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS booking_status text NOT NULL DEFAULT 'pending'
    CHECK (booking_status IN ('pending', 'confirmed', 'rejected', 'expired')),
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid;

-- Update get_table_seat_status to expose per-seat payment/booking breakdown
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
    AND c.active = true
    AND c.payment_status = 'approved';

  SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), '{}')
  INTO v_pending
  FROM public.checkins c, LATERAL unnest(c.selected_seats) AS s
  WHERE c.table_id = p_table_id
    AND c.active = true
    AND c.payment_status = 'pending'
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

-- Admin RPC: list all seat bookings with customer, table, seat, and payment details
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
    c.active,
    c.checked_in_at,
    c.reviewed_at
  FROM public.checkins c
  ORDER BY c.checked_in_at DESC
  LIMIT 100;
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_seat_bookings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_seat_bookings() TO authenticated;

-- Admin RPC: atomically approve or reject a booking's payment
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
    active = CASE WHEN p_decision = 'approved' THEN true ELSE false END,
    reviewed_at = now(),
    reviewed_by = auth.uid()
  WHERE id = p_booking_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'table_id', v_row.table_id,
    'payment_status', v_row.payment_status,
    'booking_status', v_row.booking_status,
    'active', v_row.active
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_booking_payment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_booking_payment(uuid, text) TO authenticated;
