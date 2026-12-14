-- Fix check_in_customer failing on expired table_holds and allow clearing holds when table is set to available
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
SET search_path = pg_catalog, extensions, public
AS $$
DECLARE
  v_status text;
  v_token text;
  v_expires timestamptz;
BEGIN
  IF coalesce(cardinality(p_selected_seats), 0) < 1 OR cardinality(p_selected_seats) > 100
    OR EXISTS (SELECT 1 FROM unnest(p_selected_seats) AS s WHERE s IS NULL)
  THEN
    RAISE EXCEPTION 'At least one seat must be selected';
  END IF;

  -- Clean up any expired holds for this table first
  DELETE FROM private_security.table_holds
  WHERE table_id = p_table_id AND expires_at <= now();

  SELECT status INTO v_status FROM public.tables WHERE id = p_table_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table not found';
  END IF;

  PERFORM public.check_in_customer_unlocked(
    p_table_id, p_customer_name, p_mobile, p_dob, p_e2ee_payload, p_selected_seats
  );

  v_token := encode(gen_random_bytes(32), 'hex');
  SELECT now() + make_interval(mins => hold_minutes) INTO v_expires
  FROM private_security.booking_settings WHERE id = 1;

  INSERT INTO private_security.table_holds(table_id, token_hash, selected_seats, expires_at)
  VALUES (p_table_id, encode(digest(v_token::bytea, 'sha256'), 'hex'), p_selected_seats, v_expires)
  ON CONFLICT (table_id) DO UPDATE
    SET token_hash = EXCLUDED.token_hash,
        selected_seats = EXCLUDED.selected_seats,
        expires_at = EXCLUDED.expires_at;

  RETURN jsonb_build_object('hold_token', v_token, 'expires_at', v_expires);
END;
$$;

REVOKE ALL ON FUNCTION public.check_in_customer(integer, text, text, date, jsonb, integer[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_in_customer(integer, text, text, date, jsonb, integer[]) TO anon, authenticated;
