ALTER TABLE public.reviews ADD COLUMN order_id uuid UNIQUE REFERENCES public.orders(id) ON DELETE RESTRICT,
  ADD COLUMN admin_reply text CHECK (length(admin_reply) BETWEEN 1 AND 1000),
  ADD COLUMN replied_at timestamptz,
  ADD COLUMN severe boolean NOT NULL DEFAULT false;

UPDATE public.reviews SET severe=(rating<=2 OR dish='Complaint') WHERE NOT is_demo;
CREATE INDEX reviews_severe_recent_idx ON public.reviews(created_at DESC) WHERE severe;

DROP FUNCTION public.submit_feedback(text,integer,text,text);
CREATE FUNCTION public.submit_feedback(
  p_order_id uuid,p_token text,p_rating integer,p_comment text,p_kind text
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_comment text := btrim(p_comment);
BEGIN
  IF NOT private_security.has_bill_token(p_order_id,p_token) THEN
    RAISE EXCEPTION 'Order unavailable' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_order FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR v_order.payment_status<>'paid' OR v_order.status='cancelled' THEN
    RAISE EXCEPTION 'Feedback requires a paid order' USING ERRCODE='PT409';
  END IF;
  IF coalesce(length(v_comment),0) NOT BETWEEN 1 AND 1000 OR coalesce(p_rating,0) NOT BETWEEN 1 AND 5
    OR p_kind IS NULL OR p_kind NOT IN ('Feedback','Complaint') OR v_comment ~ '[<>[:cntrl:]]' THEN
    RAISE EXCEPTION 'Invalid feedback';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reviews WHERE order_id=p_order_id) THEN
    RAISE EXCEPTION 'Feedback already submitted' USING ERRCODE='PT409';
  END IF;
  IF length(v_comment) >= 24 THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(regexp_replace(lower(v_comment),'[[:space:]]+',' ','g'),7341));
  END IF;
  IF length(v_comment) >= 24 AND EXISTS (
    SELECT 1 FROM public.reviews
    WHERE created_at>=now()-interval '1 day' AND NOT is_demo AND rating=p_rating AND dish=p_kind
    AND regexp_replace(lower(comment),'[[:space:]]+',' ','g')=regexp_replace(lower(v_comment),'[[:space:]]+',' ','g')
  ) THEN RAISE EXCEPTION 'Duplicate feedback' USING ERRCODE='PT409'; END IF;
  INSERT INTO public.reviews(order_id,customer_name,rating,comment,dish,severe)
  VALUES(p_order_id,v_order.customer_name,p_rating,v_comment,p_kind,p_rating<=2 OR p_kind='Complaint');
END;
$$;

-- Direct public access would reveal names and linkage between reviews and orders.
DROP POLICY IF EXISTS rev_select_public ON public.reviews;
REVOKE SELECT ON public.reviews FROM PUBLIC, anon;
CREATE FUNCTION public.get_public_reviews()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC),'[]')
  FROM (
    SELECT id,rating,comment,created_at,is_demo FROM public.reviews
    WHERE dish IS DISTINCT FROM 'Complaint' AND NOT severe
      AND comment !~* '(@|https?://|[0-9][0-9 ()+.-]{6,}[0-9])'
    ORDER BY created_at DESC LIMIT 6
  ) AS r
$$;

CREATE FUNCTION public.get_my_feedback(p_order_id uuid,p_token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT private_security.has_bill_token(p_order_id,p_token) THEN
    RAISE EXCEPTION 'Order unavailable' USING ERRCODE='42501';
  END IF;
  RETURN (SELECT jsonb_build_object('rating',rating,'comment',comment,'dish',dish,
    'admin_reply',admin_reply,'replied_at',replied_at) FROM public.reviews WHERE order_id=p_order_id);
END;
$$;

CREATE FUNCTION public.get_admin_feedback()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.severe DESC,r.created_at DESC),'[]')
    FROM (SELECT id,rating,comment,dish,severe,admin_reply,created_at FROM public.reviews WHERE NOT is_demo
      ORDER BY severe DESC,created_at DESC LIMIT 100) AS r);
END;
$$;

CREATE FUNCTION public.reply_to_feedback(p_review_id uuid,p_reply text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501'; END IF;
  IF coalesce(length(btrim(p_reply)),0) NOT BETWEEN 1 AND 1000 OR p_reply ~ '[<>[:cntrl:]]' THEN
    RAISE EXCEPTION 'Invalid reply';
  END IF;
  UPDATE public.reviews SET admin_reply=btrim(p_reply),replied_at=now()
  WHERE id=p_review_id AND NOT is_demo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Review unavailable'; END IF;
  INSERT INTO public.admin_audit_logs(admin_id,action,details)
  VALUES(auth.uid(),'reply_to_feedback',jsonb_build_object('review_id',p_review_id));
END;
$$;

REVOKE ALL ON FUNCTION public.submit_feedback(uuid,text,integer,text,text),public.get_public_reviews(),
  public.get_my_feedback(uuid,text),public.get_admin_feedback(),public.reply_to_feedback(uuid,text)
FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_feedback(uuid,text,integer,text,text),public.get_public_reviews(),
  public.get_my_feedback(uuid,text) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_feedback(),public.reply_to_feedback(uuid,text) TO authenticated;
