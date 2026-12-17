-- Permanent fix for:
-- 1. Atomic seat booking, expired hold/pending-checkin cleanup, and accurate get_table_seat_status
-- 2. Server-side geofence response with distance_meters, accuracy_meters, and radius_meters

-- Allow multiple concurrent holds per table (for different seats) by keying on token_hash
ALTER TABLE private_security.table_holds
  DROP CONSTRAINT IF EXISTS table_holds_table_id_key;

CREATE INDEX IF NOT EXISTS idx_table_holds_table_expires
  ON private_security.table_holds (table_id, expires_at);

CREATE INDEX IF NOT EXISTS idx_checkins_table_status_created
  ON public.checkins (table_id, payment_status, booking_status, created_at);

-- 1. Accurate get_table_seat_status: includes approved checkins, active pending checkins (<15m), and active holds
CREATE OR REPLACE FUNCTION public.get_table_seat_status(p_table_id integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_security
AS $$
DECLARE
  v_total int;
  v_approved int[];
  v_pending_checkins int[];
  v_active_holds int[];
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
  INTO v_pending_checkins
  FROM public.checkins c, LATERAL unnest(c.selected_seats) AS s
  WHERE c.table_id = p_table_id
    AND c.payment_status = 'pending'
    AND c.booking_status <> 'rejected'
    AND c.created_at > now() - interval '15 minutes'
    AND NOT (s = ANY(v_approved));

  SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), '{}')
  INTO v_active_holds
  FROM private_security.table_holds h, LATERAL unnest(h.selected_seats) AS s
  WHERE h.table_id = p_table_id
    AND h.expires_at > now()
    AND NOT (s = ANY(v_approved));

  SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), '{}')
  INTO v_pending
  FROM unnest(v_pending_checkins || v_active_holds) AS s;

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

-- 2. Atomic check_in_customer with advisory lock per table and expired hold cleanup
CREATE OR REPLACE FUNCTION public.check_in_customer(
  p_table_id integer,
  p_customer_name text,
  p_mobile text,
  p_dob date DEFAULT NULL,
  p_e2ee_payload jsonb DEFAULT NULL,
  p_selected_seats integer[] DEFAULT '{1}'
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
BEGIN
  IF coalesce(cardinality(p_selected_seats), 0) < 1 OR cardinality(p_selected_seats) > 100
    OR EXISTS (SELECT 1 FROM unnest(p_selected_seats) AS s WHERE s IS NULL)
  THEN
    RAISE EXCEPTION 'At least one seat must be selected';
  END IF;

  -- Serialize concurrent check-ins for the same table
  PERFORM pg_advisory_xact_lock(p_table_id);

  -- Clean up expired holds and abandoned pending checkins for this table
  DELETE FROM private_security.table_holds
  WHERE table_id = p_table_id AND expires_at <= now();

  UPDATE public.checkins
  SET booking_status = 'rejected'
  WHERE table_id = p_table_id
    AND payment_status = 'pending'
    AND booking_status <> 'rejected'
    AND created_at <= now() - interval '15 minutes';

  SELECT status INTO v_status FROM public.tables WHERE id = p_table_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table not found';
  END IF;

  -- Check against active holds for this table
  IF EXISTS (
    SELECT 1
    FROM private_security.table_holds h, LATERAL unnest(h.selected_seats) AS s
    WHERE h.table_id = p_table_id
      AND h.expires_at > now()
      AND s = ANY(p_selected_seats)
  ) THEN
    RAISE EXCEPTION 'One or more selected seats are already occupied';
  END IF;

  PERFORM public.check_in_customer_unlocked(
    p_table_id, p_customer_name, p_mobile, p_dob, p_e2ee_payload, p_selected_seats
  );

  v_token := encode(gen_random_bytes(32), 'hex');
  SELECT COALESCE(hold_minutes, 15) INTO v_hold_minutes
  FROM private_security.booking_settings WHERE id = 1;
  v_expires := now() + make_interval(mins => v_hold_minutes);

  INSERT INTO private_security.table_holds(table_id, token_hash, selected_seats, expires_at)
  VALUES (p_table_id, encode(digest(v_token::bytea, 'sha256'), 'hex'), p_selected_seats, v_expires);

  RETURN jsonb_build_object('hold_token', v_token, 'expires_at', v_expires);
END;
$$;

REVOKE ALL ON FUNCTION public.check_in_customer(integer, text, text, date, jsonb, integer[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_in_customer(integer, text, text, date, jsonb, integer[]) TO anon, authenticated;

-- 3. Enhanced verify_geofence_access returning distance_meters, accuracy_meters, and radius_meters
CREATE OR REPLACE FUNCTION public.verify_geofence_access(
  p_lat double precision,
  p_lng double precision,
  p_accuracy double precision,
  p_timestamp bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg public.hotel_geofence%ROWTYPE;
  v_now_ms bigint := (extract(epoch from now()) * 1000)::bigint;
  v_dlat double precision;
  v_dlng double precision;
  v_a double precision;
  v_dist double precision;
  v_allowed boolean := false;
  v_reason text := 'outside_boundary';
BEGIN
  SELECT * INTO v_cfg FROM public.hotel_geofence WHERE id = 1;
  IF NOT FOUND OR NOT v_cfg.enabled THEN
    RETURN jsonb_build_object(
      'allowed', true,
      'reason', 'geofence_disabled',
      'distance_meters', 0,
      'accuracy_meters', round(COALESCE(p_accuracy, 0)::numeric, 1),
      'radius_meters', COALESCE(v_cfg.radius_meters, 0)
    );
  END IF;

  IF p_lat IS NULL OR p_lng IS NULL OR p_lat < -90 OR p_lat > 90 OR p_lng < -180 OR p_lng > 180 THEN
    INSERT INTO public.geofence_scan_logs (allowed, reason, accuracy_meters) VALUES (false, 'invalid_coordinates', p_accuracy);
    RETURN jsonb_build_object('allowed', false, 'reason', 'invalid_coordinates');
  END IF;

  IF abs(v_now_ms - COALESCE(p_timestamp, 0)) > 60000 THEN
    INSERT INTO public.geofence_scan_logs (allowed, reason, accuracy_meters) VALUES (false, 'stale_timestamp_replay', p_accuracy);
    RETURN jsonb_build_object('allowed', false, 'reason', 'stale_timestamp_replay');
  END IF;

  IF p_accuracy IS NULL OR p_accuracy > v_cfg.max_accuracy_meters THEN
    INSERT INTO public.geofence_scan_logs (allowed, reason, accuracy_meters) VALUES (false, 'inaccurate_gps', p_accuracy);
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'inaccurate_gps',
      'accuracy_meters', round(COALESCE(p_accuracy, 0)::numeric, 1),
      'max_accuracy_meters', v_cfg.max_accuracy_meters
    );
  END IF;

  v_dlat := radians(p_lat - v_cfg.latitude);
  v_dlng := radians(p_lng - v_cfg.longitude);
  v_a := sin(v_dlat / 2)^2 + cos(radians(v_cfg.latitude)) * cos(radians(p_lat)) * sin(v_dlng / 2)^2;
  v_dist := 6371000 * 2 * atan2(sqrt(v_a), sqrt(1 - v_a));

  IF v_cfg.shape = 'rectangle' AND v_cfg.min_lat IS NOT NULL AND v_cfg.max_lat IS NOT NULL AND v_cfg.min_lng IS NOT NULL AND v_cfg.max_lng IS NOT NULL THEN
    v_allowed := p_lat BETWEEN v_cfg.min_lat AND v_cfg.max_lat AND p_lng BETWEEN v_cfg.min_lng AND v_cfg.max_lng;
  ELSE
    v_allowed := v_dist <= v_cfg.radius_meters;
  END IF;

  v_reason := CASE WHEN v_allowed THEN 'inside_boundary' ELSE 'outside_boundary' END;
  INSERT INTO public.geofence_scan_logs (allowed, reason, distance_meters, accuracy_meters)
  VALUES (v_allowed, v_reason, v_dist, p_accuracy);

  RETURN jsonb_build_object(
    'allowed', v_allowed,
    'reason', v_reason,
    'distance_meters', round(v_dist::numeric, 1),
    'accuracy_meters', round(p_accuracy::numeric, 1),
    'radius_meters', v_cfg.radius_meters
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_geofence_access(double precision, double precision, double precision, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_geofence_access(double precision, double precision, double precision, bigint) TO anon, authenticated;
