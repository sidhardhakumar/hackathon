ALTER TABLE public.admin_report_settings ALTER COLUMN whatsapp_number DROP DEFAULT;
ALTER TABLE public.admin_report_settings ALTER COLUMN whatsapp_number DROP NOT NULL;

-- Remove the historical default recipient only when no explicit admin update is recorded.
UPDATE public.admin_report_settings SET whatsapp_number=NULL WHERE id=1 AND NOT EXISTS (
  SELECT 1 FROM public.admin_audit_logs WHERE action='update_whatsapp_number'
);

CREATE TABLE private_security.notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('new_order','payment_success','payment_failure','booking_confirmation',
    'severe_complaint','daily_summary','ai_recommendation')),
  event_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  available_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  lease uuid,
  finished_at timestamptz,
  UNIQUE(kind,event_key)
);
CREATE INDEX notification_outbox_queue_idx ON private_security.notification_outbox(available_at)
WHERE finished_at IS NULL AND attempts<3;

CREATE TABLE public.notification_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notification_id uuid NOT NULL REFERENCES private_security.notification_outbox(id) ON DELETE RESTRICT,
  attempt integer NOT NULL CHECK(attempt BETWEEN 1 AND 3),
  provider text NOT NULL CHECK(provider IN ('stub','whatsapp')),
  result text NOT NULL CHECK(result IN ('stub','accepted','retry','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(notification_id,attempt)
);
ALTER TABLE private_security.notification_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_security.notification_outbox,public.notification_log FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.notification_log TO authenticated;
CREATE POLICY admin_notification_log ON public.notification_log FOR SELECT TO authenticated USING(public.is_admin());

CREATE FUNCTION private_security.enqueue_admin_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'orders' THEN
      INSERT INTO private_security.notification_outbox(kind,event_key) VALUES('new_order',NEW.id::text)
      ON CONFLICT DO NOTHING;
    WHEN 'bill_payments' THEN
      INSERT INTO private_security.notification_outbox(kind,event_key) VALUES('payment_success',NEW.id::text)
      ON CONFLICT DO NOTHING;
    WHEN 'razorpay_attempts' THEN
      INSERT INTO private_security.notification_outbox(kind,event_key) VALUES('payment_failure',NEW.idempotency_key::text)
      ON CONFLICT DO NOTHING;
    WHEN 'table_holds' THEN
      INSERT INTO private_security.notification_outbox(kind,event_key) VALUES('booking_confirmation',NEW.order_id::text)
      ON CONFLICT DO NOTHING;
    WHEN 'reviews' THEN
      INSERT INTO private_security.notification_outbox(kind,event_key) VALUES('severe_complaint',NEW.id::text)
      ON CONFLICT DO NOTHING;
  END CASE;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Notification queue failures must never abort an order, checkout or review.
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private_security.enqueue_admin_notification() FROM PUBLIC,anon,authenticated;

CREATE TRIGGER notify_new_order AFTER INSERT ON public.orders
FOR EACH ROW EXECUTE FUNCTION private_security.enqueue_admin_notification();
CREATE TRIGGER notify_payment_success AFTER INSERT ON public.bill_payments
FOR EACH ROW EXECUTE FUNCTION private_security.enqueue_admin_notification();
CREATE TRIGGER notify_payment_failure AFTER UPDATE OF state ON public.razorpay_attempts
FOR EACH ROW WHEN(NEW.state='failed' AND OLD.state IS DISTINCT FROM NEW.state)
EXECUTE FUNCTION private_security.enqueue_admin_notification();
CREATE TRIGGER notify_booking_confirmation AFTER UPDATE OF confirmed_at ON private_security.table_holds
FOR EACH ROW WHEN(NEW.confirmed_at IS NOT NULL AND OLD.confirmed_at IS NULL)
EXECUTE FUNCTION private_security.enqueue_admin_notification();
CREATE TRIGGER notify_severe_complaint AFTER INSERT ON public.reviews
FOR EACH ROW WHEN(NEW.severe AND NOT NEW.is_demo)
EXECUTE FUNCTION private_security.enqueue_admin_notification();

CREATE FUNCTION public.queue_admin_summary()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501'; END IF;
  INSERT INTO private_security.notification_outbox(kind,event_key)
  VALUES('daily_summary', ((now() AT TIME ZONE 'Asia/Kolkata')::date)::text)
  ON CONFLICT DO NOTHING;
END;
$$;

CREATE FUNCTION public.claim_admin_notifications()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  v_claimed jsonb;
BEGIN
    WITH jobs AS (
      SELECT id FROM private_security.notification_outbox
      WHERE finished_at IS NULL AND available_at<=now() AND attempts<3
      ORDER BY available_at LIMIT 5 FOR UPDATE SKIP LOCKED
    ), claimed AS (
      UPDATE private_security.notification_outbox AS q SET attempts=q.attempts+1,
        available_at=now()+interval '2 minutes',lease=gen_random_uuid()
      FROM jobs WHERE q.id=jobs.id
      RETURNING q.id,q.kind,q.event_key,q.lease
    )
    SELECT coalesce(jsonb_agg((to_jsonb(c) - 'event_key') || jsonb_build_object('recipient',s.whatsapp_number,'message',
      CASE WHEN c.kind='daily_summary' THEN (
        SELECT format('%s orders today · ₹%s net collected',
          (SELECT count(*) FROM public.orders WHERE status<>'cancelled'
            AND (created_at AT TIME ZONE 'Asia/Kolkata')::date=c.event_key::date),
          coalesce(sum(amount_paise-refunded_paise),0)::numeric/100)
        FROM public.bill_payments WHERE source<>'historical'
          AND (created_at AT TIME ZONE 'Asia/Kolkata')::date=c.event_key::date
      ) WHEN c.kind='ai_recommendation' THEN CASE split_part(c.event_key,':',2)
        WHEN 'staff_peak' THEN 'Plan staffing around the busiest recorded hours.'
        WHEN 'prep_popular' THEN 'Prioritize prep for the most ordered items.'
        WHEN 'review_feedback' THEN 'Review flagged feedback and recurring complaints.'
        ELSE 'Collect more data before changing operations.' END
      ELSE to_char(now() AT TIME ZONE 'Asia/Kolkata','DD Mon YYYY HH24:MI') END)),'[]') INTO v_claimed
    FROM claimed AS c LEFT JOIN public.admin_report_settings AS s ON s.id=1;
  RETURN v_claimed;
END;
$$;

CREATE FUNCTION public.finish_admin_notification(p_id uuid,p_lease uuid,p_provider text,p_delivered boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  v_attempt integer;
BEGIN
  IF p_provider IS NULL OR p_provider NOT IN ('stub','whatsapp') OR p_delivered IS NULL THEN
    RAISE EXCEPTION 'Invalid notification result';
  END IF;
  UPDATE private_security.notification_outbox
  SET finished_at=CASE WHEN p_delivered OR attempts>=3 THEN now() ELSE NULL END,
    available_at=now()+make_interval(mins=>attempts*2),lease=NULL
  WHERE id=p_id AND lease=p_lease AND finished_at IS NULL RETURNING attempts INTO v_attempt;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.notification_log(notification_id,attempt,provider,result)
  VALUES(p_id,v_attempt,p_provider,CASE WHEN p_delivered AND p_provider='stub' THEN 'stub'
    WHEN p_delivered THEN 'accepted' WHEN v_attempt>=3 THEN 'failed' ELSE 'retry' END);
END;
$$;

REVOKE ALL ON FUNCTION public.queue_admin_summary(), public.claim_admin_notifications(),
  public.finish_admin_notification(uuid,uuid,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.queue_admin_summary() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_admin_notifications(),
  public.finish_admin_notification(uuid,uuid,text,boolean) TO service_role;
