/*
# FIFO Order Serving at Peak Capacity (Scalable for 500+ concurrent users)

## Behavior
  1. Every order receives a monotonic `queue_number` from `order_queue_seq` (lock-free).
  2. `kitchen_settings.peak_order_limit` (default 10, configurable 1..500) defines the
     peak threshold for active unserved orders (`status IN ('received', 'preparing', 'ready')`).
  3. Below peak (`active_count < peak_order_limit`): normal mode — no FIFO restriction.
  4. At or above peak (`active_count >= peak_order_limit`): FIFO mode activates
     automatically. Orders beyond the active `peak_order_limit` FIFO window remain
     queued in `'received'` until earlier orders are served or cancelled, guaranteeing
     that customers who ordered first are served first.
  5. Partial index `idx_orders_fifo_active` keeps FIFO counting, ranking, and
     Chef Dashboard fetching fast even at 500+ concurrent orders.
*/

-- ========== 1. Kitchen settings (single-row configuration) ==========
CREATE TABLE IF NOT EXISTS kitchen_settings (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  peak_order_limit int NOT NULL DEFAULT 10 CHECK (peak_order_limit BETWEEN 1 AND 500),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO kitchen_settings (id, peak_order_limit)
VALUES (1, 10)
ON CONFLICT (id) DO NOTHING;

DROP TRIGGER IF EXISTS trg_kitchen_settings_updated ON kitchen_settings;
CREATE TRIGGER trg_kitchen_settings_updated BEFORE UPDATE ON kitchen_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE kitchen_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ks_select_staff" ON kitchen_settings;
CREATE POLICY "ks_select_staff" ON kitchen_settings FOR SELECT
  TO authenticated USING (is_staff());

REVOKE INSERT, UPDATE, DELETE ON kitchen_settings FROM PUBLIC, anon, authenticated;
REVOKE SELECT ON kitchen_settings FROM PUBLIC, anon;
GRANT  SELECT ON kitchen_settings TO authenticated;

-- ========== 2. Monotonic FIFO queue_number on orders ==========
CREATE SEQUENCE IF NOT EXISTS order_queue_seq;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS queue_number bigint;

-- Backfill any existing rows chronologically so FIFO order matches historical creation.
WITH numbered AS (
  SELECT id, row_number() OVER (ORDER BY created_at ASC, id ASC) AS rn
  FROM orders
  WHERE queue_number IS NULL
)
UPDATE orders o
SET queue_number = n.rn
FROM numbered n
WHERE o.id = n.id;

SELECT setval(
  'order_queue_seq',
  GREATEST(COALESCE((SELECT MAX(queue_number) FROM orders), 0), 1),
  EXISTS (SELECT 1 FROM orders)
);

ALTER TABLE orders ALTER COLUMN queue_number SET DEFAULT nextval('order_queue_seq');
ALTER TABLE orders ALTER COLUMN queue_number SET NOT NULL;

-- Partial index for active kitchen orders (fast O(log N) under 500+ concurrent orders)
CREATE INDEX IF NOT EXISTS idx_orders_fifo_active
  ON orders (queue_number ASC)
  WHERE status IN ('received', 'preparing', 'ready');

CREATE INDEX IF NOT EXISTS idx_orders_created_desc
  ON orders (created_at DESC);

-- ========== 3. set_peak_order_limit (staff only) ==========
CREATE OR REPLACE FUNCTION set_peak_order_limit(p_limit int)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'Peak order limit must be between 1 and 500';
  END IF;

  INSERT INTO kitchen_settings (id, peak_order_limit)
  VALUES (1, p_limit)
  ON CONFLICT (id) DO UPDATE SET peak_order_limit = EXCLUDED.peak_order_limit;

  RETURN p_limit;
END;
$$;

REVOKE ALL ON FUNCTION set_peak_order_limit(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION set_peak_order_limit(int) TO authenticated;

-- ========== 4. advance_order_status with Peak FIFO enforcement ==========
CREATE OR REPLACE FUNCTION advance_order_status(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_current text;
  v_next text;
  v_table_id int;
  v_queue_num bigint;
  v_flow text[] := ARRAY['received', 'preparing', 'ready', 'served'];
  v_idx int;
  v_peak_limit int;
  v_active_count int;
  v_fifo_rank int;
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT status, table_id, queue_number
  INTO v_current, v_table_id, v_queue_num
  FROM orders
  WHERE id = p_order_id;

  IF v_current IS NULL THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  v_idx := array_position(v_flow, v_current);
  IF v_idx IS NULL OR v_idx >= array_length(v_flow, 1) THEN
    RAISE EXCEPTION 'Cannot advance order from status: %', v_current;
  END IF;

  -- Enforce strict FIFO window ONLY when peak kitchen capacity is reached
  IF v_current = 'received' THEN
    SELECT COALESCE((SELECT peak_order_limit FROM kitchen_settings WHERE id = 1), 10)
    INTO v_peak_limit;

    SELECT count(*)::int INTO v_active_count
    FROM orders
    WHERE status IN ('received', 'preparing', 'ready');

    IF v_active_count >= v_peak_limit THEN
      SELECT 1 + count(*)::int INTO v_fifo_rank
      FROM orders
      WHERE status IN ('received', 'preparing', 'ready')
        AND queue_number < v_queue_num;

      IF v_fifo_rank > v_peak_limit THEN
        RAISE EXCEPTION 'Peak capacity reached (% active). Serve earlier FIFO orders first (queue #% > limit %).',
          v_active_count, v_fifo_rank, v_peak_limit;
      END IF;
    END IF;
  END IF;

  v_next := v_flow[v_idx + 1];

  UPDATE orders SET status = v_next WHERE id = p_order_id;

  -- When order is served, set table to waiting_bill
  IF v_next = 'served' THEN
    UPDATE tables SET status = 'waiting_bill' WHERE id = v_table_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION advance_order_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION advance_order_status(uuid) TO authenticated;

-- ========== 5. get_chef_kitchen_state (single fast RPC for 500+ orders) ==========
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
BEGIN
  IF NOT is_staff() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  v_safe_limit := LEAST(GREATEST(COALESCE(p_served_limit, 40), 1), 200);

  SELECT COALESCE((SELECT peak_order_limit FROM kitchen_settings WHERE id = 1), 10)
  INTO v_peak_limit;

  SELECT count(*)::int INTO v_active_count
  FROM orders
  WHERE status IN ('received', 'preparing', 'ready');

  v_is_peak := v_active_count >= v_peak_limit;

  -- Active orders: FIFO order (oldest queue_number first) when peak is reached,
  -- or newest first when below peak (preserving original Chef Dashboard order).
  WITH active AS (
    SELECT
      o.*,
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
      o.*,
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
