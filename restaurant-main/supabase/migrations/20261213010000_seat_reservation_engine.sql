-- Centralized Seat Reservation Engine
-- States: RESERVED -> CONFIRMED -> COMPLETED (plus CANCELLED / EXPIRED)
-- Enforces unique active seat reservation at the PostgreSQL constraint level.

CREATE TABLE IF NOT EXISTS public.seat_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id integer NOT NULL REFERENCES public.tables(id) ON DELETE CASCADE,
  seat_number integer NOT NULL CHECK (seat_number >= 1),
  checkin_id uuid REFERENCES public.checkins(id) ON DELETE SET NULL,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'RESERVED'
    CHECK (status IN ('RESERVED', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'EXPIRED')),
  idempotency_key text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Database-level guarantee: only ONE active (RESERVED or CONFIRMED) reservation per (table_id, seat_number)
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_seat_reservation
  ON public.seat_reservations (table_id, seat_number)
  WHERE status IN ('RESERVED', 'CONFIRMED');

CREATE UNIQUE INDEX IF NOT EXISTS uq_seat_reservation_idempotency
  ON public.seat_reservations (idempotency_key, seat_number)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_seat_reservations_table_status
  ON public.seat_reservations (table_id, status, expires_at);

ALTER TABLE public.seat_reservations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view active seat reservation status" ON public.seat_reservations;
CREATE POLICY "Public can view active seat reservation status"
  ON public.seat_reservations FOR SELECT
  TO anon, authenticated
  USING (true);

-- Audit / failure log table
CREATE TABLE IF NOT EXISTS public.reservation_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid,
  table_id integer,
  seat_number integer,
  correlation_id text,
  event text NOT NULL,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.reservation_logs ENABLE ROW LEVEL SECURITY;

-- Expire ONLY unconfirmed RESERVED holds; NEVER release CONFIRMED or COMPLETED bookings
CREATE OR REPLACE FUNCTION public.expire_stale_seat_reservations(p_table_id integer DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  UPDATE public.seat_reservations
  SET status = 'EXPIRED',
      updated_at = now()
  WHERE status = 'RESERVED'
    AND expires_at IS NOT NULL
    AND expires_at <= now()
    AND (p_table_id IS NULL OR table_id = p_table_id);

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Authoritative seat status combining seat_reservations + approved/active checkins
CREATE OR REPLACE FUNCTION public.get_table_seat_status(p_table_id integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_security
AS $$
DECLARE
  v_total int;
  v_confirmed int[];
  v_reserved int[];
  v_occupied int[];
BEGIN
  PERFORM public.expire_stale_seat_reservations(p_table_id);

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
  INTO v_confirmed
  FROM (
    SELECT seat_number AS s FROM public.seat_reservations
    WHERE table_id = p_table_id AND status = 'CONFIRMED'
    UNION
    SELECT s FROM public.checkins c, LATERAL unnest(c.selected_seats) AS s
    WHERE c.table_id = p_table_id
      AND c.payment_status = 'approved'
      AND c.booking_status <> 'rejected'
  ) t;

  SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), '{}')
  INTO v_reserved
  FROM (
    SELECT seat_number AS s FROM public.seat_reservations
    WHERE table_id = p_table_id AND status = 'RESERVED' AND (expires_at IS NULL OR expires_at > now())
    UNION
    SELECT s FROM private_security.table_holds h, LATERAL unnest(h.selected_seats) AS s
    WHERE h.table_id = p_table_id AND h.expires_at > now()
  ) t
  WHERE NOT (s = ANY(v_confirmed));

  SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), '{}')
  INTO v_occupied
  FROM unnest(v_confirmed || v_reserved) AS s;

  RETURN jsonb_build_object(
    'total_seats', v_total,
    'occupied_seats', to_jsonb(v_occupied),
    'approved_seats', to_jsonb(v_confirmed),
    'pending_seats', to_jsonb(v_reserved)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_table_seat_status(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_table_seat_status(integer) TO anon, authenticated;

-- Atomic check_in_customer with idempotency key and unique-constraint enforcement
CREATE OR REPLACE FUNCTION public.check_in_customer(
  p_table_id integer,
  p_customer_name text,
  p_mobile text,
  p_dob date DEFAULT NULL,
  p_e2ee_payload jsonb DEFAULT NULL,
  p_selected_seats integer[] DEFAULT '{1}',
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions, public, private_security
AS $$
DECLARE
  v_status text;
  v_token text;
  v_expires timestamptz;
  v_hold_minutes int := 15;
  v_seat int;
  v_existing_expires timestamptz;
BEGIN
  IF coalesce(cardinality(p_selected_seats), 0) < 1 OR cardinality(p_selected_seats) > 100
    OR EXISTS (SELECT 1 FROM unnest(p_selected_seats) AS s WHERE s IS NULL OR s < 1)
  THEN
    RAISE EXCEPTION 'At least one valid seat must be selected';
  END IF;

  PERFORM pg_advisory_xact_lock(p_table_id);

  -- Clean up expired holds and reservations
  PERFORM public.expire_stale_seat_reservations(p_table_id);
  DELETE FROM private_security.table_holds
  WHERE table_id = p_table_id AND expires_at <= now();

  -- Idempotency check: if this exact request already reserved seats, return cleanly
  IF p_idempotency_key IS NOT NULL THEN
    SELECT expires_at INTO v_existing_expires
    FROM public.seat_reservations
    WHERE idempotency_key = p_idempotency_key
      AND status IN ('RESERVED', 'CONFIRMED')
    LIMIT 1;
    IF FOUND THEN
      v_token := encode(gen_random_bytes(32), 'hex');
      INSERT INTO private_security.table_holds(table_id, token_hash, selected_seats, expires_at)
      VALUES (p_table_id, encode(digest(v_token::bytea, 'sha256'), 'hex'), p_selected_seats, v_existing_expires);
      RETURN jsonb_build_object('hold_token', v_token, 'expires_at', v_existing_expires, 'idempotent', true);
    END IF;
  END IF;

  SELECT status INTO v_status FROM public.tables WHERE id = p_table_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table % not found', p_table_id;
  END IF;

  SELECT COALESCE(hold_minutes, 15) INTO v_hold_minutes
  FROM private_security.booking_settings WHERE id = 1;
  v_expires := now() + make_interval(mins => v_hold_minutes);

  -- Insert into seat_reservations; unique index uq_active_seat_reservation prevents any duplicate
  FOREACH v_seat IN ARRAY p_selected_seats LOOP
    BEGIN
      INSERT INTO public.seat_reservations (table_id, seat_number, status, idempotency_key, expires_at)
      VALUES (p_table_id, v_seat, 'RESERVED', p_idempotency_key, v_expires);
    EXCEPTION WHEN unique_violation THEN
      INSERT INTO public.reservation_logs (table_id, seat_number, correlation_id, event, detail)
      VALUES (p_table_id, v_seat, p_idempotency_key, 'SEAT_CONFLICT', 'Seat already reserved or confirmed');
      RAISE EXCEPTION 'Seat % at Table % is already reserved or occupied', v_seat, p_table_id;
    END;
  END LOOP;

  PERFORM public.check_in_customer_unlocked(
    p_table_id, p_customer_name, p_mobile, p_dob, p_e2ee_payload, p_selected_seats
  );

  v_token := encode(gen_random_bytes(32), 'hex');
  INSERT INTO private_security.table_holds(table_id, token_hash, selected_seats, expires_at)
  VALUES (p_table_id, encode(digest(v_token::bytea, 'sha256'), 'hex'), p_selected_seats, v_expires);

  RETURN jsonb_build_object('hold_token', v_token, 'expires_at', v_expires);
END;
$$;

REVOKE ALL ON FUNCTION public.check_in_customer(integer, text, text, date, jsonb, integer[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_in_customer(integer, text, text, date, jsonb, integer[], text) TO anon, authenticated;

-- Confirm reservation on verified payment (never expired once CONFIRMED)
CREATE OR REPLACE FUNCTION public.confirm_seat_reservation(
  p_table_id integer,
  p_order_id uuid,
  p_seats integer[] DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.seat_reservations
  SET status = 'CONFIRMED',
      order_id = p_order_id,
      expires_at = NULL,
      updated_at = now()
  WHERE table_id = p_table_id
    AND status = 'RESERVED'
    AND (p_seats IS NULL OR seat_number = ANY(p_seats));
END;
$$;

-- Cancel reservation on payment failure or user cancellation
CREATE OR REPLACE FUNCTION public.cancel_seat_reservation(
  p_table_id integer,
  p_seats integer[] DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.seat_reservations
  SET status = 'CANCELLED',
      updated_at = now()
  WHERE table_id = p_table_id
    AND status = 'RESERVED'
    AND (p_seats IS NULL OR seat_number = ANY(p_seats));
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_seat_reservation(integer, uuid, integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_seat_reservation(integer, uuid, integer[]) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.cancel_seat_reservation(integer, integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_seat_reservation(integer, integer[]) TO anon, authenticated, service_role;
