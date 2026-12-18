-- Ensure anon and authenticated can view public.tables, and authenticated can update.

GRANT SELECT ON public.tables TO anon, authenticated;
GRANT UPDATE ON public.tables TO authenticated;

DROP POLICY IF EXISTS "Anyone can view tables" ON public.tables;
CREATE POLICY "Anyone can view tables"
ON public.tables
FOR SELECT
TO anon, authenticated
USING (true);
