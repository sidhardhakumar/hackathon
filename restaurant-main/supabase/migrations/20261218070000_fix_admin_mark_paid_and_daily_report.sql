-- Fix Admin "Mark as Paid" permission denied on public.orders
GRANT UPDATE ON public.orders TO authenticated;

DROP POLICY IF EXISTS "Admins can update orders" ON public.orders;
CREATE POLICY "Admins can update orders"
  ON public.orders FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());
