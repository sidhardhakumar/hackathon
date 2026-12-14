-- Serialize check-ins per table so concurrent requests cannot reserve the same seat.
ALTER FUNCTION public.check_in_customer(int, text, text, date, jsonb, int[])
  RENAME TO check_in_customer_unlocked;

REVOKE ALL ON FUNCTION public.check_in_customer_unlocked(int, text, text, date, jsonb, int[])
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.check_in_customer(
  p_table_id int,
  p_customer_name text,
  p_mobile text,
  p_dob date DEFAULT NULL,
  p_e2ee_payload jsonb DEFAULT NULL,
  p_selected_seats int[] DEFAULT '{}'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF COALESCE(array_length(p_selected_seats, 1), 0) = 0 THEN
    RAISE EXCEPTION 'At least one seat must be selected';
  END IF;

  PERFORM 1
  FROM public.tables
  WHERE id = p_table_id
  FOR UPDATE;

  PERFORM public.check_in_customer_unlocked(
    p_table_id,
    p_customer_name,
    p_mobile,
    p_dob,
    p_e2ee_payload,
    p_selected_seats
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_in_customer(int, text, text, date, jsonb, int[])
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_in_customer(int, text, text, date, jsonb, int[])
  TO anon, authenticated;
