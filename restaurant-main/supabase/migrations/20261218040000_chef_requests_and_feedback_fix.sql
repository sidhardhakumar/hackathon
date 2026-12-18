-- 1. Chef Requests table, RLS, grants, and realtime
CREATE TABLE IF NOT EXISTS public.chef_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chef_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  chef_email text,
  message text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

ALTER TABLE public.chef_requests ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON public.chef_requests TO authenticated;

DROP POLICY IF EXISTS "Staff can insert own chef requests" ON public.chef_requests;
CREATE POLICY "Staff can insert own chef requests"
ON public.chef_requests
FOR INSERT
TO authenticated
WITH CHECK (public.is_staff() AND (chef_id IS NULL OR chef_id = auth.uid()));

DROP POLICY IF EXISTS "Staff can view own chef requests" ON public.chef_requests;
CREATE POLICY "Staff can view own chef requests"
ON public.chef_requests
FOR SELECT
TO authenticated
USING (public.is_staff() AND chef_id = auth.uid());

DROP POLICY IF EXISTS "Admins can view all chef requests" ON public.chef_requests;
CREATE POLICY "Admins can view all chef requests"
ON public.chef_requests
FOR SELECT
TO authenticated
USING (public.is_admin());

DROP POLICY IF EXISTS "Admins can update chef requests" ON public.chef_requests;
CREATE POLICY "Admins can update chef requests"
ON public.chef_requests
FOR UPDATE
TO authenticated
USING (public.is_admin())
WITH CHECK (public.is_admin());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.chef_requests;
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END IF;
END $$;

-- 2. Customer Feedback table, grants, and RLS policies
CREATE TABLE IF NOT EXISTS public.customer_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid REFERENCES public.orders(id) ON DELETE CASCADE,
  menu_item_id uuid REFERENCES public.menu_items(id) ON DELETE SET NULL,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text,
  payment_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.customer_feedback ENABLE ROW LEVEL SECURITY;

GRANT INSERT ON public.customer_feedback TO anon, authenticated;
GRANT SELECT ON public.customer_feedback TO authenticated;

DROP POLICY IF EXISTS "Anyone can submit feedback" ON public.customer_feedback;
CREATE POLICY "Anyone can submit feedback"
ON public.customer_feedback
FOR INSERT
TO anon, authenticated
WITH CHECK (true);

DROP POLICY IF EXISTS "Admins can view feedback" ON public.customer_feedback;
CREATE POLICY "Admins can view feedback"
ON public.customer_feedback
FOR SELECT
TO authenticated
USING (public.is_admin());
