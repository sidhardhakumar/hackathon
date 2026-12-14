/*
# End-to-End Encryption, Payment Transaction Integrity & Security Hardening

## What this secures
  1. Private key schema (`private_security`): inaccessible to Supabase PostgREST API
     (`PUBLIC`, `anon`, `authenticated`). Holds 256-bit AES/PGP and HMAC keys.
  2. Client-side WebCrypto E2EE support (`security_keys`): stores Admin's RSA-OAEP-2048
     public key (SPKI) and PBKDF2-AES-GCM wrapped private key (`is_admin()` only).
  3. Encrypted Customer PII (`checkins`):
     - Plaintext `mobile` and `dob` are never persisted; stored encrypted with `pgcrypto`
       (`mobile_enc`, `dob_enc`), masked (`******1234`), HMAC-hashed (`mobile_hash`),
       and optionally client-side E2EE encrypted (`e2ee_payload`).
     - Existing plaintext rows are migrated and scrubbed.
     - Access restricted to `is_admin()` only (`chef` and `anon` cannot read `checkins`).
  4. Order Access Tokens & Privacy (`orders` + `place_order_secure` + `get_order_details`):
     - `place_order_secure` generates a 256-bit random `access_token`, stores only its
       SHA-256 hash (`access_token_hash`), and returns `{ order_id, access_token }`.
     - `get_order_details(p_order_id, p_access_token)` requires a matching token OR
       `is_staff()`. Third parties with only an order UUID cannot view order/bill details.
  5. Encrypted & HMAC-Signed Payment Transactions (`payment_transactions`):
     - `pay_order` records encrypted amount, method, and transaction reference with an
       HMAC-SHA256 integrity tag (`integrity_hmac`) detectable against DB tampering.
     - `get_admin_transactions()` (`is_admin()` only) decrypts and verifies HMAC integrity.
  6. Additional loophole closures:
     - `get_chef_kitchen_state` redacts `payment_method` for non-admin staff.
     - `reviews` insert policy blocks `<` / `>` tags and enforces clean lengths.
*/

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Ensure both `public` and Supabase's `extensions` schema are on the migration search_path
SET search_path TO public, extensions;

-- ========== 1. Private key vault schema (not exposed by PostgREST) ==========
CREATE SCHEMA IF NOT EXISTS private_security;
REVOKE ALL ON SCHEMA private_security FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private_security.keys (
  name text PRIMARY KEY,
  key_value text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON TABLE private_security.keys FROM PUBLIC, anon, authenticated;

INSERT INTO private_security.keys (name, key_value)
VALUES
  ('pii_enc_key', encode(gen_random_bytes(32), 'hex')),
  ('txn_hmac_key', encode(gen_random_bytes(32), 'hex'))
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION private_security.get_key(p_name text)
RETURNS text
LANGUAGE sql
SECURITY DEFINER SET search_path = private_security, extensions, public
AS $$
  SELECT key_value FROM private_security.keys WHERE name = p_name;
$$;

REVOKE ALL ON FUNCTION private_security.get_key(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private_security.mask_mobile(p_mobile text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_mobile IS NULL OR length(p_mobile) < 4 THEN '**********'
    ELSE repeat('*', GREATEST(length(p_mobile) - 4, 6)) || right(p_mobile, 4)
  END;
$$;

REVOKE ALL ON FUNCTION private_security.mask_mobile(text) FROM PUBLIC, anon, authenticated;

-- ========== 2. Client-side E2EE keypair registry (Admin Vault) ==========
CREATE TABLE IF NOT EXISTS security_keys (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key_spki text NOT NULL,
  encrypted_private_key text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_security_keys_updated ON security_keys;
CREATE TRIGGER trg_security_keys_updated BEFORE UPDATE ON security_keys
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE security_keys ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE security_keys FROM PUBLIC, anon, authenticated;

-- Public can fetch ONLY the RSA-OAEP public key (to encrypt PII in browser before sending)
CREATE OR REPLACE FUNCTION get_e2ee_public_key()
RETURNS text
LANGUAGE sql
SECURITY DEFINER SET search_path = public
AS $$
  SELECT public_key_spki FROM security_keys WHERE id = 1;
$$;

REVOKE ALL ON FUNCTION get_e2ee_public_key() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_e2ee_public_key() TO anon, authenticated;

-- Admin only: initialize/rotate E2EE keypair & retrieve wrapped private key
CREATE OR REPLACE FUNCTION set_e2ee_keypair(
  p_public_key_spki text,
  p_encrypted_private_key text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  IF p_public_key_spki IS NULL OR length(p_public_key_spki) < 100 OR length(p_public_key_spki) > 4096 THEN
    RAISE EXCEPTION 'Invalid public key';
  END IF;

  IF p_encrypted_private_key IS NULL OR length(p_encrypted_private_key) < 50 OR length(p_encrypted_private_key) > 16384 THEN
    RAISE EXCEPTION 'Invalid encrypted private key';
  END IF;

  INSERT INTO security_keys (id, public_key_spki, encrypted_private_key)
  VALUES (1, p_public_key_spki, p_encrypted_private_key)
  ON CONFLICT (id) DO UPDATE SET
    public_key_spki = EXCLUDED.public_key_spki,
    encrypted_private_key = EXCLUDED.encrypted_private_key;
END;
$$;

REVOKE ALL ON FUNCTION set_e2ee_keypair(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION set_e2ee_keypair(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION get_admin_e2ee_vault()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_row security_keys%ROWTYPE;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT * INTO v_row FROM security_keys WHERE id = 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'public_key_spki', v_row.public_key_spki,
    'encrypted_private_key', v_row.encrypted_private_key,
    'updated_at', v_row.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION get_admin_e2ee_vault() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION get_admin_e2ee_vault() TO authenticated;

-- ========== 3. Encrypt checkins PII & restrict to Admin only ==========
ALTER TABLE checkins ADD COLUMN IF NOT EXISTS mobile_masked text;
ALTER TABLE checkins ADD COLUMN IF NOT EXISTS mobile_hash text;
ALTER TABLE checkins ADD COLUMN IF NOT EXISTS mobile_enc bytea;
ALTER TABLE checkins ADD COLUMN IF NOT EXISTS dob_enc bytea;
ALTER TABLE checkins ADD COLUMN IF NOT EXISTS e2ee_payload jsonb;

-- Encrypt and scrub any existing plaintext mobile / dob rows
UPDATE checkins
SET
  mobile_masked = COALESCE(mobile_masked, private_security.mask_mobile(mobile)),
  mobile_hash   = COALESCE(mobile_hash, encode(hmac(mobile::bytea, private_security.get_key('txn_hmac_key')::bytea, 'sha256'), 'hex')),
  mobile_enc    = COALESCE(mobile_enc, pgp_sym_encrypt(mobile, private_security.get_key('pii_enc_key'), 'cipher-algo=aes256')),
  dob_enc       = CASE
                    WHEN dob_enc IS NOT NULL THEN dob_enc
                    WHEN dob IS NOT NULL THEN pgp_sym_encrypt(dob::text, private_security.get_key('pii_enc_key'), 'cipher-algo=aes256')
                    ELSE NULL
                  END,
  mobile        = private_security.mask_mobile(mobile),
  dob           = NULL
WHERE mobile_enc IS NULL OR mobile !~ '^\*+\d{4}$';

-- Restrict checkins SELECT to Admin only (chefs no longer see customer check-in PII)
DROP POLICY IF EXISTS "ci_select_staff" ON checkins;
DROP POLICY IF EXISTS "ci_select_admin" ON checkins;
CREATE POLICY "ci_select_admin" ON checkins FOR SELECT
  TO authenticated USING (is_admin());

REVOKE SELECT ON checkins FROM PUBLIC, anon;
GRANT  SELECT ON checkins TO authenticated;

-- Drop old 4-arg signature so only the upgraded function exists
DROP FUNCTION IF EXISTS check_in_customer(int, text, text, date);

CREATE OR REPLACE FUNCTION check_in_customer(
  p_table_id int,
  p_customer_name text,
  p_mobile text,
  p_dob date DEFAULT NULL,
  p_e2ee_payload jsonb DEFAULT NULL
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

  IF NOT EXISTS (SELECT 1 FROM tables WHERE id = p_table_id) THEN
    RAISE EXCEPTION 'Table not found';
  END IF;

  v_enc_key := private_security.get_key('pii_enc_key');
  v_hmac_key := private_security.get_key('txn_hmac_key');
  v_masked := private_security.mask_mobile(p_mobile);

  INSERT INTO checkins (
    table_id, customer_name, mobile, dob,
    mobile_masked, mobile_hash, mobile_enc, dob_enc, e2ee_payload
  )
  VALUES (
    p_table_id, v_clean_name, v_masked, NULL,
    v_masked,
    encode(hmac(p_mobile::bytea, v_hmac_key::bytea, 'sha256'), 'hex'),
    pgp_sym_encrypt(p_mobile, v_enc_key, 'cipher-algo=aes256'),
    CASE WHEN p_dob IS NOT NULL
      THEN pgp_sym_encrypt(p_dob::text, v_enc_key, 'cipher-algo=aes256')
      ELSE NULL
    END,
    p_e2ee_payload
  );

  -- Only reserve a free table; never clobber an occupied / waiting_bill table.
  UPDATE tables SET status = 'reserved'
  WHERE id = p_table_id AND status = 'available';
END;
$$;

REVOKE ALL ON FUNCTION check_in_customer(int, text, text, date, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION check_in_customer(int, text, text, date, jsonb) TO anon, authenticated;

-- Admin-only RPC to view check-ins with server-decrypted PII (+ optional E2EE envelope)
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
        THEN pgp_sym_decrypt(c.mobile_enc, v_enc_key)
        ELSE c.mobile
      END AS mobile_decrypted,
      CASE WHEN c.dob_enc IS NOT NULL
        THEN pgp_sym_decrypt(c.dob_enc, v_enc_key)
        ELSE NULL
      END AS dob_decrypted,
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

-- ========== 4. Order access tokens & payment transactions table ==========
ALTER TABLE orders ADD COLUMN IF NOT EXISTS access_token_hash text;

-- Backfill any pre-existing orders without a token hash so none are left publicly open
UPDATE orders
SET access_token_hash = encode(digest(gen_random_bytes(32), 'sha256'), 'hex')
WHERE access_token_hash IS NULL;

CREATE TABLE IF NOT EXISTS payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  invoice_number text NOT NULL,
  amount_enc bytea NOT NULL,
  method_enc bytea NOT NULL,
  reference_enc bytea,
  e2ee_payload jsonb,
  integrity_hmac text NOT NULL,
  recorded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_txn_order ON payment_transactions(order_id);
CREATE INDEX IF NOT EXISTS idx_payment_txn_created ON payment_transactions(created_at DESC);

ALTER TABLE payment_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pt_select_admin" ON payment_transactions;
CREATE POLICY "pt_select_admin" ON payment_transactions FOR SELECT
  TO authenticated USING (is_admin());

REVOKE ALL ON TABLE payment_transactions FROM PUBLIC, anon, authenticated;
GRANT  SELECT ON TABLE payment_transactions TO authenticated;

-- Secure order placement returning { order_id, access_token }
CREATE OR REPLACE FUNCTION place_order_secure(
  p_table_id int,
  p_customer_name text,
  p_special_instructions text DEFAULT '',
  p_items jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_order_id uuid;
  v_access_token text;
  v_token_hash text;
  v_clean_name text;
  v_clean_instr text;
BEGIN
  v_clean_name := trim(COALESCE(p_customer_name, ''));
  IF v_clean_name ~ '[<>]' THEN
    RAISE EXCEPTION 'Invalid characters in customer name';
  END IF;

  v_clean_instr := COALESCE(p_special_instructions, '');
  IF v_clean_instr ~ '[<>]' THEN
    RAISE EXCEPTION 'Invalid characters in special instructions';
  END IF;

  v_order_id := place_order(p_table_id, v_clean_name, v_clean_instr, p_items);

  v_access_token := encode(gen_random_bytes(32), 'hex');
  v_token_hash := encode(digest(v_access_token::bytea, 'sha256'), 'hex');

  UPDATE orders
  SET access_token_hash = v_token_hash
  WHERE id = v_order_id;

  RETURN jsonb_build_object(
    'order_id', v_order_id,
    'access_token', v_access_token
  );
END;
$$;

REVOKE ALL ON FUNCTION place_order_secure(int, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION place_order_secure(int, text, text, jsonb) TO anon, authenticated;

-- Prevent bypassing token generation via legacy place_order by also setting a random hash if called directly
CREATE OR REPLACE FUNCTION place_order(
  p_table_id int,
  p_customer_name text,
  p_special_instructions text DEFAULT '',
  p_items jsonb DEFAULT '[]'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_order_id uuid;
  v_invoice text;
  v_subtotal numeric(10,2) := 0;
  v_gst numeric(10,2);
  v_grand numeric(10,2);
  v_item_count int := 0;
  v_item jsonb;
  v_menu_price numeric(10,2);
  v_menu_name text;
  v_qty int;
  v_menu_id uuid;
  v_clean_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tables WHERE id = p_table_id) THEN
    RAISE EXCEPTION 'Table not found';
  END IF;

  v_clean_name := trim(COALESCE(p_customer_name, ''));
  IF length(v_clean_name) < 2 OR length(v_clean_name) > 80 THEN
    RAISE EXCEPTION 'Customer name must be between 2 and 80 characters';
  END IF;
  IF v_clean_name ~ '[<>]' THEN
    RAISE EXCEPTION 'Invalid characters in customer name';
  END IF;

  IF p_special_instructions IS NOT NULL AND length(p_special_instructions) > 500 THEN
    RAISE EXCEPTION 'Special instructions too long';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Cannot place an empty order';
  END IF;

  IF jsonb_array_length(p_items) > 50 THEN
    RAISE EXCEPTION 'Too many items in one order';
  END IF;

  v_invoice := 'INV' || to_char(now(), 'YYMMDD') || '-' || lpad(nextval('invoice_seq')::text, 5, '0');

  FOR v_item IN SELECT jsonb_array_elements(p_items)
  LOOP
    IF jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'Invalid order item format';
    END IF;

    IF NULLIF(v_item->>'menu_item_id', '') IS NULL OR NULLIF(v_item->>'quantity', '') IS NULL THEN
      RAISE EXCEPTION 'Order item missing menu_item_id or quantity';
    END IF;

    v_menu_id := (v_item->>'menu_item_id')::uuid;
    v_qty := (v_item->>'quantity')::int;

    IF v_qty IS NULL OR v_qty < 1 OR v_qty > 100 THEN
      RAISE EXCEPTION 'Invalid quantity';
    END IF;

    SELECT price INTO v_menu_price
    FROM menu_items
    WHERE id = v_menu_id AND is_available = true;

    IF v_menu_price IS NULL THEN
      RAISE EXCEPTION 'Menu item not found or unavailable: %', v_menu_id;
    END IF;

    v_subtotal := v_subtotal + (v_menu_price * v_qty);
    v_item_count := v_item_count + v_qty;
  END LOOP;

  v_gst := round(v_subtotal * 0.05, 2);
  v_grand := v_subtotal + v_gst;

  INSERT INTO orders (
    table_id, customer_name, status,
    subtotal, gst, grand_total,
    special_instructions, invoice_number, item_count,
    payment_status, access_token_hash
  )
  VALUES (
    p_table_id, v_clean_name, 'received',
    v_subtotal, v_gst, v_grand,
    COALESCE(p_special_instructions, ''), v_invoice, v_item_count,
    'pending', encode(digest(gen_random_bytes(32), 'sha256'), 'hex')
  )
  RETURNING id INTO v_order_id;

  FOR v_item IN SELECT jsonb_array_elements(p_items)
  LOOP
    v_menu_id := (v_item->>'menu_item_id')::uuid;
    v_qty := (v_item->>'quantity')::int;

    SELECT price, name INTO v_menu_price, v_menu_name
    FROM menu_items
    WHERE id = v_menu_id AND is_available = true;

    IF v_menu_price IS NULL THEN
      RAISE EXCEPTION 'Menu item not found or unavailable: %', v_menu_id;
    END IF;

    INSERT INTO order_items (order_id, menu_item_id, name, quantity, price)
    VALUES (v_order_id, v_menu_id, v_menu_name, v_qty, v_menu_price);
  END LOOP;

  UPDATE tables SET status = 'occupied' WHERE id = p_table_id;

  RETURN v_order_id;
END;
$$;

REVOKE ALL ON FUNCTION place_order(int, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION place_order(int, text, text, jsonb) TO anon, authenticated;

-- Upgrade get_order_details to require capability token OR staff login, and hide access_token_hash
DROP FUNCTION IF EXISTS get_order_details(uuid);

CREATE OR REPLACE FUNCTION get_order_details(
  p_order_id uuid,
  p_access_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_order orders%ROWTYPE;
  v_items jsonb;
  v_token_ok boolean := false;
  v_is_staff boolean := false;
  v_is_admin boolean := false;
  v_order_json jsonb;
BEGIN
  IF p_order_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_order FROM orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_is_staff := is_staff();
  v_is_admin := is_admin();

  IF p_access_token IS NOT NULL AND length(p_access_token) > 0 AND v_order.access_token_hash IS NOT NULL THEN
    v_token_ok := (
      encode(digest(p_access_token::bytea, 'sha256'), 'hex') = v_order.access_token_hash
    );
  END IF;

  IF NOT v_is_staff AND NOT v_token_ok THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(oi) ORDER BY oi.id), '[]'::jsonb)
  INTO v_items
  FROM order_items oi
  WHERE oi.order_id = p_order_id;

  v_order_json := to_jsonb(v_order) - 'access_token_hash';

  -- Non-admin staff (chefs) do not need payment method details
  IF v_is_staff AND NOT v_is_admin AND NOT v_token_ok THEN
    v_order_json := v_order_json || jsonb_build_object('payment_method', NULL);
  END IF;

  RETURN jsonb_build_object(
    'order', v_order_json,
    'items', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION get_order_details(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_order_details(uuid, text) TO anon, authenticated;

-- ========== 5. Encrypt & HMAC-sign payment transactions in pay_order ==========
DROP FUNCTION IF EXISTS pay_order(uuid, text);

CREATE OR REPLACE FUNCTION pay_order(
  p_order_id uuid,
  p_method text,
  p_reference text DEFAULT NULL,
  p_e2ee_payload jsonb DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, extensions, private_security
AS $$
DECLARE
  v_table_id int;
  v_current_status text;
  v_order_status text;
  v_grand_total numeric(10,2);
  v_invoice text;
  v_enc_key text;
  v_hmac_key text;
  v_clean_ref text;
  v_now timestamptz := now();
  v_hmac_input text;
  v_hmac text;
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT table_id, payment_status, status, grand_total, invoice_number
  INTO v_table_id, v_current_status, v_order_status, v_grand_total, v_invoice
  FROM orders WHERE id = p_order_id;

  IF v_table_id IS NULL THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  IF v_order_status = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot pay a cancelled order';
  END IF;

  IF v_current_status = 'paid' THEN
    RAISE EXCEPTION 'Order already paid';
  END IF;

  IF p_method IS NULL OR p_method NOT IN
     ('razorpay', 'upi', 'gpay', 'phonepe', 'paytm', 'card', 'cash') THEN
    RAISE EXCEPTION 'Invalid payment method';
  END IF;

  v_clean_ref := NULLIF(trim(COALESCE(p_reference, '')), '');
  IF v_clean_ref IS NOT NULL AND (length(v_clean_ref) > 120 OR v_clean_ref ~ '[<>]') THEN
    RAISE EXCEPTION 'Invalid payment reference';
  END IF;

  IF p_e2ee_payload IS NOT NULL AND length(p_e2ee_payload::text) > 8192 THEN
    RAISE EXCEPTION 'Invalid encrypted payload';
  END IF;

  v_enc_key := private_security.get_key('pii_enc_key');
  v_hmac_key := private_security.get_key('txn_hmac_key');

  v_hmac_input := p_order_id::text || '|' || v_invoice || '|' || v_grand_total::text || '|' || p_method || '|' || to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  v_hmac := encode(hmac(v_hmac_input::bytea, v_hmac_key::bytea, 'sha256'), 'hex');

  INSERT INTO payment_transactions (
    order_id, invoice_number, amount_enc, method_enc, reference_enc,
    e2ee_payload, integrity_hmac, recorded_by, created_at
  )
  VALUES (
    p_order_id,
    v_invoice,
    pgp_sym_encrypt(v_grand_total::text, v_enc_key, 'cipher-algo=aes256'),
    pgp_sym_encrypt(p_method, v_enc_key, 'cipher-algo=aes256'),
    CASE WHEN v_clean_ref IS NOT NULL
      THEN pgp_sym_encrypt(v_clean_ref, v_enc_key, 'cipher-algo=aes256')
      ELSE NULL
    END,
    p_e2ee_payload,
    v_hmac,
    auth.uid(),
    v_now
  );

  UPDATE orders
    SET payment_status = 'paid', payment_method = p_method
    WHERE id = p_order_id;

  -- Free the table only when nothing else on it is still unpaid.
  IF NOT EXISTS (
    SELECT 1 FROM orders
    WHERE table_id = v_table_id
      AND id <> p_order_id
      AND payment_status = 'pending'
      AND status <> 'cancelled'
  ) THEN
    UPDATE tables SET status = 'available' WHERE id = v_table_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION pay_order(uuid, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pay_order(uuid, text, text, jsonb) TO authenticated;

-- Admin-only RPC to read & verify encrypted payment transactions
CREATE OR REPLACE FUNCTION get_admin_transactions(p_limit int DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, extensions, private_security
AS $$
DECLARE
  v_enc_key text;
  v_hmac_key text;
  v_safe_limit int;
  v_rows jsonb;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  v_safe_limit := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
  v_enc_key := private_security.get_key('pii_enc_key');
  v_hmac_key := private_security.get_key('txn_hmac_key');

  WITH txns AS (
    SELECT
      pt.id,
      pt.order_id,
      pt.invoice_number,
      pgp_sym_decrypt(pt.amount_enc, v_enc_key) AS amount_decrypted,
      pgp_sym_decrypt(pt.method_enc, v_enc_key) AS method_decrypted,
      CASE WHEN pt.reference_enc IS NOT NULL
        THEN pgp_sym_decrypt(pt.reference_enc, v_enc_key)
        ELSE NULL
      END AS reference_decrypted,
      pt.e2ee_payload,
      pt.integrity_hmac,
      (
        encode(
          hmac(
            (
              pt.order_id::text || '|' ||
              pt.invoice_number || '|' ||
              pgp_sym_decrypt(pt.amount_enc, v_enc_key) || '|' ||
              pgp_sym_decrypt(pt.method_enc, v_enc_key) || '|' ||
              to_char(pt.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
            )::bytea,
            v_hmac_key::bytea,
            'sha256'
          ),
          'hex'
        ) = pt.integrity_hmac
      ) AS hmac_valid,
      pt.created_at
    FROM payment_transactions pt
    ORDER BY pt.created_at DESC
    LIMIT v_safe_limit
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(txns) ORDER BY txns.created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM txns;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION get_admin_transactions(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION get_admin_transactions(int) TO authenticated;

-- ========== 6. Harden get_chef_kitchen_state (strip token hash & payment method) ==========
CREATE OR REPLACE FUNCTION get_chef_kitchen_state(p_served_limit int DEFAULT 40)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_peak_limit int;
  v_active_count int;
  v_is_peak boolean;
  v_active_orders jsonb;
  v_served_orders jsonb;
  v_safe_limit int;
  v_is_admin boolean;
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  v_is_admin := is_admin();
  v_safe_limit := LEAST(GREATEST(COALESCE(p_served_limit, 40), 1), 200);

  SELECT COALESCE((SELECT peak_order_limit FROM kitchen_settings WHERE id = 1), 10)
  INTO v_peak_limit;

  SELECT count(*)::int INTO v_active_count
  FROM orders
  WHERE status IN ('received', 'preparing', 'ready');

  v_is_peak := v_active_count >= v_peak_limit;

  WITH active AS (
    SELECT
      o.id, o.table_id, o.customer_name, o.status, o.subtotal, o.gst, o.grand_total,
      o.special_instructions,
      CASE WHEN v_is_admin THEN o.payment_method ELSE NULL END AS payment_method,
      o.payment_status, o.invoice_number, o.item_count, o.queue_number,
      o.created_at, o.updated_at,
      row_number() OVER (ORDER BY o.queue_number ASC)::int AS fifo_rank,
      COALESCE(
        (
          SELECT jsonb_agg(to_jsonb(oi) ORDER BY oi.id)
          FROM order_items oi
          WHERE oi.order_id = o.id
        ),
        '[]'::jsonb
      ) AS items
    FROM orders o
    WHERE o.status IN ('received', 'preparing', 'ready')
    ORDER BY o.queue_number ASC
    LIMIT 600
  )
  SELECT COALESCE(
    jsonb_agg(
      to_jsonb(active)
      ORDER BY CASE WHEN v_is_peak THEN active.queue_number ELSE -active.queue_number END ASC
    ),
    '[]'::jsonb
  )
  INTO v_active_orders
  FROM active;

  WITH served AS (
    SELECT
      o.id, o.table_id, o.customer_name, o.status, o.subtotal, o.gst, o.grand_total,
      o.special_instructions,
      CASE WHEN v_is_admin THEN o.payment_method ELSE NULL END AS payment_method,
      o.payment_status, o.invoice_number, o.item_count, o.queue_number,
      o.created_at, o.updated_at,
      NULL::int AS fifo_rank,
      COALESCE(
        (
          SELECT jsonb_agg(to_jsonb(oi) ORDER BY oi.id)
          FROM order_items oi
          WHERE oi.order_id = o.id
        ),
        '[]'::jsonb
      ) AS items
    FROM orders o
    WHERE o.status = 'served'
    ORDER BY (o.payment_status = 'pending') DESC, o.updated_at DESC
    LIMIT v_safe_limit
  )
  SELECT COALESCE(
    jsonb_agg(to_jsonb(served) ORDER BY served.updated_at DESC),
    '[]'::jsonb
  )
  INTO v_served_orders
  FROM served;

  RETURN jsonb_build_object(
    'peak_limit', v_peak_limit,
    'active_count', v_active_count,
    'is_peak', v_is_peak,
    'active_orders', v_active_orders,
    'served_orders', v_served_orders
  );
END;
$$;

REVOKE ALL ON FUNCTION get_chef_kitchen_state(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION get_chef_kitchen_state(int) TO authenticated;

-- ========== 7. Tighten reviews insert against HTML tags ==========
DROP POLICY IF EXISTS "rev_insert_public" ON reviews;
CREATE POLICY "rev_insert_public" ON reviews FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    rating BETWEEN 1 AND 5
    AND char_length(trim(customer_name)) BETWEEN 1 AND 80
    AND char_length(comment) <= 1000
    AND customer_name !~ '[<>]'
    AND comment !~ '[<>]'
    AND (dish IS NULL OR dish IN ('Feedback', 'Complaint'))
  );

RESET search_path;
