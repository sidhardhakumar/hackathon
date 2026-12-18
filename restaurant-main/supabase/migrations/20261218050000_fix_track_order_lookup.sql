-- Ensure get_order_details is executable by anon and authenticated
-- and returns order + order_items cleanly for valid token or staff.

REVOKE ALL ON FUNCTION public.get_order_details(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_order_details(uuid, text) TO anon, authenticated;
