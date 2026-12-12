-- Set default geofence to PSCMR College of Engineering & Technology, Vijayawada (16.523862, 80.613562)

ALTER TABLE public.hotel_geofence
  ADD COLUMN IF NOT EXISTS location_name text NOT NULL DEFAULT 'PSCMR College of Engineering & Technology, Vijayawada';

UPDATE public.hotel_geofence
SET
  location_name = 'PSCMR College of Engineering & Technology, Vijayawada',
  latitude = 16.523862,
  longitude = 80.613562,
  radius_meters = 150,
  shape = 'circle',
  enabled = true
WHERE id = 1;

CREATE OR REPLACE FUNCTION public.admin_update_geofence(
  p_shape text,
  p_latitude double precision,
  p_longitude double precision,
  p_radius_meters double precision,
  p_min_lat double precision DEFAULT NULL,
  p_max_lat double precision DEFAULT NULL,
  p_min_lng double precision DEFAULT NULL,
  p_max_lng double precision DEFAULT NULL,
  p_enabled boolean DEFAULT true,
  p_location_name text DEFAULT 'PSCMR College of Engineering & Technology, Vijayawada'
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

  IF p_latitude IS NULL OR p_latitude < -90 OR p_latitude > 90 OR p_longitude IS NULL OR p_longitude < -180 OR p_longitude > 180 THEN
    RAISE EXCEPTION 'Invalid coordinates' USING ERRCODE = '22023';
  END IF;

  IF p_radius_meters IS NULL OR p_radius_meters <= 0 OR p_radius_meters > 50000 THEN
    RAISE EXCEPTION 'Invalid radius' USING ERRCODE = '22023';
  END IF;

  UPDATE public.hotel_geofence
  SET
    location_name = COALESCE(NULLIF(trim(p_location_name), ''), location_name),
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

REVOKE ALL ON FUNCTION public.admin_update_geofence(text, double precision, double precision, double precision, double precision, double precision, double precision, double precision, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_geofence(text, double precision, double precision, double precision, double precision, double precision, double precision, double precision, boolean, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_reset_geofence()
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
    location_name = 'PSCMR College of Engineering & Technology, Vijayawada',
    shape = 'circle',
    latitude = 16.523862,
    longitude = 80.613562,
    radius_meters = 150,
    min_lat = NULL,
    max_lat = NULL,
    min_lng = NULL,
    max_lng = NULL,
    enabled = true,
    updated_at = now(),
    updated_by = auth.uid()
  WHERE id = 1
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reset_geofence() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reset_geofence() TO authenticated;
