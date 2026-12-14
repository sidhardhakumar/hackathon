/*
# Smart Table Check-in: Seat-Level Selection & Real-Time Admin Sync

## Changes
  1. `checkins.selected_seats` (`int[]`): stores the specific seat numbers chosen
     during check-in.
  2. `get_table_seat_status(p_table_id int)`: public/kiosk-safe RPC returning
     `{ table_id, total_seats, status, occupied_seats }` without exposing any PII.
  3. `check_in_customer(...)`: validates `p_selected_seats` against table capacity
     and prevents duplicate seat assignments on active tables.
  4. `get_admin_checkins(...)`: includes `selected_seats` and `seat_count`.
*/

ALTER TABLE checkins ADD COLUMN IF NOT EXISTS selected_seats int[] NOT NULL DEFAULT '{}';

-- Public-safe seat availability lookup (no PII)
CREATE OR REPLACE FUNCTION get_table_seat_status(p_table_id int)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_table tables%ROWTYPE;
  v_occupied int[];
BEGIN
  SELECT * INTO v_table FROM tables WHERE id = p_table_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_table.status = 'available' THEN
    v_occupied := '{}';
  ELSE
    SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), '{}')
    INTO v_occupied
    FROM checkins c, unnest(c.selected_seats) AS s
    WHERE c.table_id = p_table_id
      AND c.created_at >= now() - interval '12 hours';
  END IF;

  RETURN jsonb_build_object(
    'table_id', v_table.id,
    'total_seats', v_table.seats,
    'status', v_table.status,
    'occupied_seats', to_jsonb(v_occupied)
  );
END;
$$;

REVOKE ALL ON FUNCTION get_table_seat_status(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_table_seat_status(int) TO anon, authenticated;

-- Upgrade check_in_customer with seat selection validation
DROP FUNCTION IF EXISTS check_in_customer(int, text, text, date, jsonb);

CREATE OR REPLACE FUNCTION check_in_customer(
  p_table_id int,
  p_customer_name text,
  p_mobile text,
  p_dob date DEFAULT NULL,
  p_e2ee_payload jsonb DEFAULT NULL,
  p_selected_seats int[] DEFAULT '{}'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, extensions, private_security
AS $$
DECLARE
  v_clean_name text;
  v_enc_key text;
  v_hmac_key text;
  v_masked text;
  v_seats int;
  v_table_status text;
  v_seat int;
  v_occupied int[];
  v_deduped int[];
BEGIN
  v_clean_name := trim(COALESCE(p_customer_name, ''));

  IF length(v_clean_name) < 2 OR length(v_clean_name) > 80 THEN
    RAISE EXCEPTION 'Name must be between 2 and 80 characters';
  END IF;

  IF v_clean_name ~ '[<>]' THEN
    RAISE EXCEPTION 'Invalid characters in name';
  END IF;

  IF p_mobile IS NULL OR p_mobile !~ '^\d{10}$' THEN
    RAISE EXCEPTION 'Invalid mobile number';
  END IF;

  IF p_dob IS NOT NULL AND (p_dob > current_date OR p_dob < date '1900-01-01') THEN
    RAISE EXCEPTION 'Invalid date of birth';
  END IF;

  IF p_e2ee_payload IS NOT NULL AND length(p_e2ee_payload::text) > 8192 THEN
    RAISE EXCEPTION 'Invalid encrypted payload';
  END IF;

  SELECT seats, status INTO v_seats, v_table_status FROM tables WHERE id = p_table_id;
  IF v_seats IS NULL THEN
    RAISE EXCEPTION 'Table not found';
  END IF;

  -- Deduplicate & validate selected seats if provided
  SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), '{}')
  INTO v_deduped
  FROM unnest(COALESCE(p_selected_seats, '{}')) AS s;

  IF array_length(v_deduped, 1) IS NOT NULL THEN
    FOREACH v_seat IN ARRAY v_deduped LOOP
      IF v_seat < 1 OR v_seat > v_seats THEN
        RAISE EXCEPTION 'Invalid seat number % for table %', v_seat, p_table_id;
      END IF;
    END LOOP;

    IF v_table_status <> 'available' THEN
      SELECT COALESCE(array_agg(DISTINCT s), '{}')
      INTO v_occupied
      FROM checkins c, unnest(c.selected_seats) AS s
      WHERE c.table_id = p_table_id
        AND c.created_at >= now() - interval '12 hours';

      IF v_deduped && v_occupied THEN
        RAISE EXCEPTION 'One or more selected seats are already occupied';
      END IF;
    END IF;
  END IF;

  v_enc_key := private_security.get_key('pii_enc_key');
  v_hmac_key := private_security.get_key('txn_hmac_key');
  v_masked := private_security.mask_mobile(p_mobile);

  INSERT INTO checkins (
    table_id, customer_name, mobile, dob,
    mobile_masked, mobile_hash, mobile_enc, dob_enc, e2ee_payload, selected_seats
  )
  VALUES (
    p_table_id, v_clean_name, v_masked, NULL,
    v_masked,
    encode(extensions.hmac(p_mobile::bytea, v_hmac_key::bytea, 'sha256'), 'hex'),
    extensions.pgp_sym_encrypt(p_mobile, v_enc_key, 'cipher-algo=aes256'),
    CASE WHEN p_dob IS NOT NULL
      THEN extensions.pgp_sym_encrypt(p_dob::text, v_enc_key, 'cipher-algo=aes256')
      ELSE NULL
    END,
    p_e2ee_payload,
    v_deduped
  );

  UPDATE tables SET status = 'reserved'
  WHERE id = p_table_id AND status = 'available';
END;
$$;

REVOKE ALL ON FUNCTION check_in_customer(int, text, text, date, jsonb, int[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION check_in_customer(int, text, text, date, jsonb, int[]) TO anon, authenticated;

-- Update get_admin_checkins to include selected_seats
CREATE OR REPLACE FUNCTION get_admin_checkins(p_limit int DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, extensions, private_security
AS $$
DECLARE
  v_enc_key text;
  v_safe_limit int;
  v_rows jsonb;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  v_safe_limit := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
  v_enc_key := private_security.get_key('pii_enc_key');

  WITH recent AS (
    SELECT
      c.id,
      c.table_id,
      c.customer_name,
      c.mobile_masked,
      CASE WHEN c.mobile_enc IS NOT NULL
        THEN extensions.pgp_sym_decrypt(c.mobile_enc, v_enc_key)
        ELSE c.mobile
      END AS mobile_decrypted,
      CASE WHEN c.dob_enc IS NOT NULL
        THEN extensions.pgp_sym_decrypt(c.dob_enc, v_enc_key)
        ELSE NULL
      END AS dob_decrypted,
      c.selected_seats,
      COALESCE(array_length(c.selected_seats, 1), 0) AS seat_count,
      c.e2ee_payload,
      c.created_at
    FROM checkins c
    ORDER BY c.created_at DESC
    LIMIT v_safe_limit
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(recent) ORDER BY recent.created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM recent;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION get_admin_checkins(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION get_admin_checkins(int) TO authenticated;
