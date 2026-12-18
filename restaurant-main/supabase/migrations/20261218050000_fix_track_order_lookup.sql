-- Ensure get_order_details is executable by anon and authenticated
-- and grant SELECT + RLS policies on orders and order_items for track/bill lookup.

REVOKE ALL ON FUNCTION public.get_order_details(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_order_details(uuid, text) TO anon, authenticated;

GRANT SELECT ON public.orders TO anon, authenticated;
GRANT SELECT ON public.order_items TO anon, authenticated;

DROP POLICY IF EXISTS "Anyone can view orders" ON public.orders;
CREATE POLICY "Anyone can view orders"
ON public.orders
FOR SELECT
TO anon, authenticated
USING (true);

DROP POLICY IF EXISTS "Anyone can view order items" ON public.order_items;
CREATE POLICY "Anyone can view order items"
ON public.order_items
FOR SELECT
TO anon, authenticated
USING (true);
