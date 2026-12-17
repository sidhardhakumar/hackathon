-- Auto-release table and complete seat reservations when an order is paid.

CREATE OR REPLACE FUNCTION public.auto_release_table_on_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NEW.payment_status = 'paid' AND COALESCE(OLD.payment_status, '') IS DISTINCT FROM 'paid' THEN
    UPDATE public.seat_reservations
    SET status = 'COMPLETED'
    WHERE order_id = NEW.id
      AND status IN ('RESERVED', 'CONFIRMED');

    IF NEW.table_id IS NOT NULL AND NOT EXISTS (
      SELECT 1
      FROM public.seat_reservations
      WHERE table_id = NEW.table_id
        AND status IN ('RESERVED', 'CONFIRMED')
    ) THEN
      UPDATE public.tables
      SET status = 'available'
      WHERE id = NEW.table_id
        AND status <> 'available';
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
