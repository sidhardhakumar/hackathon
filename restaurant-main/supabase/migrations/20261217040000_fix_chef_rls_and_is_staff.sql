-- Fix chef RLS and is_staff() / is_admin() to recognize app_metadata.role in JWT

CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    lower(COALESCE(auth.jwt() -> 'app_metadata' ->> 'role', '')) IN ('chef', 'admin')
    OR EXISTS (
      SELECT 1 FROM public.staff WHERE user_id = auth.uid()
    );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    lower(COALESCE(auth.jwt() -> 'app_metadata' ->> 'role', '')) = 'admin'
    OR EXISTS (
      SELECT 1 FROM public.staff WHERE user_id = auth.uid() AND lower(role) = 'admin'
    );
$$;

-- Ensure SELECT grants and policies on orders, order_items, tables, and seat_reservations allow is_staff()
GRANT SELECT ON public.orders TO authenticated;
GRANT SELECT ON public.order_items TO authenticated;
GRANT SELECT ON public.tables TO authenticated;

DROP POLICY IF EXISTS "Staff can view orders" ON public.orders;
CREATE POLICY "Staff can view orders"
ON public.orders
FOR SELECT
TO authenticated
USING (public.is_staff());

DROP POLICY IF EXISTS "Staff can view order items" ON public.order_items;
CREATE POLICY "Staff can view order items"
ON public.order_items
FOR SELECT
TO authenticated
USING (public.is_staff());

DROP POLICY IF EXISTS "Staff can view tables" ON public.tables;
CREATE POLICY "Staff can view tables"
ON public.tables
FOR SELECT
TO authenticated
USING (public.is_staff());

DO $$
BEGIN
  IF to_regclass('public.seat_reservations') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Staff can view seat reservations" ON public.seat_reservations;
    CREATE POLICY "Staff can view seat reservations"
    ON public.seat_reservations
    FOR SELECT
    TO authenticated
    USING (public.is_staff());
  END IF;
END $$;
c