-- Hotel Location-Based Scanner (GPS Geofencing)

CREATE TABLE IF NOT EXISTS public.hotel_geofence (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  shape text NOT NULL DEFAULT 'circle' CHECK (shape IN ('circle', 'rectangle')),
  latitude double precision NOT NULL DEFAULT 17.3850,
  longitude double precision NOT NULL DEFAULT 78.4867,
  radius_meters double precision NOT NULL DEFAULT 150 CHECK (radius_meters > 0),
  min_lat double precision,
  max_lat double precision,
  min_lng double precision,
  max_lng double precision,
  max_accuracy_meters double precision NOT NULL DEFAULT 150,
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

INSERT INTO public.hotel_geofence (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.hotel_geofence ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can read geofence" ON public.hotel_geofence;
CREATE POLICY "Anyone can read geofence"
  ON public.hotel_geofence FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE TABLE IF NOT EXISTS public.geofence_scan_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  allowed boolean NOT NULL,
  reason text NOT NULL,
  distance_meters double precision,
  accuracy_meters double precision,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.geofence_scan_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can read geofence logs" ON public.geofence_scan_logs;
CREATE POLICY "Admins can read geofence logs"
  ON public.geofence_scan_logs FOR SELECT
  TO authenticated
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.admin_update_geofence(
  p_shape text,
  p_latitude double precision,
  p_longitude double precision,
  p_radius_meters double precision,
  p_min_lat double precision DEFAULT NULL,
  p_max_lat double precision DEFAULT NULL,
  p_min_lng double precision DEFAULT NULL,
  p_max_lng double precision DEFAULT NULL,
  p_enabled boolean DEFAULT true
)
RETURNS public.hotel_geofence
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.hotel_geofence%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin access required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.hotel_geofence
  SET
    shape = p_shape,
    latitude = p_latitude,
    longitude = p_longitude,
    radius_meters = p_radius_meters,
    min_lat = p_min_lat,
    max_lat = p_max_lat,
    min_lng = p_min_lng,
    max_lng = p_max_lng,
    enabled = p_enabled,
    updated_at = now(),
    updated_by = auth.uid()
  WHERE id = 1
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_geofence(text, double precision, double precision, double precision, double precision, double precision, double precision, double precision, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_geofence(text, double precision, double precision, double precision, double precision, double precision, double precision, double precision, boolean) TO authenticated;

-- Fail-closed backend geofence verification with accuracy & anti-replay timestamp check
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
    RETURN jsonb_build_object('allowed', true, 'reason', 'geofence_disabled', 'distance_meters', 0);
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
    RETURN jsonb_build_object('allowed', false, 'reason', 'inaccurate_gps');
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

  RETURN jsonb_build_object('allowed', v_allowed, 'reason', v_reason, 'distance_meters', round(v_dist::numeric, 1));
END;
$$;

REVOKE ALL ON FUNCTION public.verify_geofence_access(double precision, double precision, double precision, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_geofence_access(double precision, double precision, double precision, bigint) TO anon, authenticated;
