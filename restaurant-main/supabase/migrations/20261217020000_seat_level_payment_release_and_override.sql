-- Seat-level payment release and Admin table status override

CREATE OR REPLACE FUNCTION public.set_table_status(p_table_id integer, p_status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_security
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  IF p_status NOT IN ('available', 'occupied', 'waiting_bill', 'reserved') THEN
    RAISE EXCEPTION 'Invalid table status';
  END IF;

  IF p_status = 'available' THEN
    DELETE FROM private_security.table_holds
    WHERE table_id = p_table_id;

    UPDATE public.seat_reservations
    SET status = 'COMPLETED'
    WHERE table_id = p_table_id
      AND status IN ('RESERVED', 'CONFIRMED');
  END IF;

  UPDATE public.tables
  SET status = p_status
  WHERE id = p_table_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table not found';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_table_status(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_table_status(integer, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.auto_release_table_on_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_active_seats integer := 0;
  v_total_seats integer := 0;
BEGIN
  IF NEW.payment_status = 'paid' AND COALESCE(OLD.payment_status, '') IS DISTINCT FROM 'paid' THEN
    UPDATE public.seat_reservations
    SET status = 'COMPLETED'
    WHERE order_id = NEW.id
      AND status IN ('RESERVED', 'CONFIRMED');

    IF NEW.table_id IS NOT NULL THEN
      SELECT seats INTO v_total_seats
      FROM public.tables
      WHERE id = NEW.table_id;

      SELECT count(*)::integer INTO v_active_seats
      FROM public.seat_reservations
      WHERE table_id = NEW.table_id
        AND status IN ('RESERVED', 'CONFIRMED');

      IF v_total_seats IS NOT NULL AND v_active_seats < v_total_seats THEN
        UPDATE public.tables
        SET status = 'available'
        WHERE id = NEW.table_id
          AND status <> 'available';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_release_table_on_payment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_auto_release_table_on_payment ON public.orders;
CREATE TRIGGER trg_auto_release_table_on_payment
AFTER UPDATE OF payment_status ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.auto_release_table_on_payment();
