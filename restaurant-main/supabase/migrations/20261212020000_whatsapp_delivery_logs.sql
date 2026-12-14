-- WhatsApp Daily AI Report Delivery Logs & Deduplication

CREATE TABLE IF NOT EXISTS public.whatsapp_delivery_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_date date NOT NULL,
  recipient text NOT NULL,
  message_type text NOT NULL CHECK (message_type IN ('text', 'document', 'audio')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts int NOT NULL DEFAULT 0,
  whatsapp_message_id text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_date, recipient, message_type)
);

ALTER TABLE public.whatsapp_delivery_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can read whatsapp logs" ON public.whatsapp_delivery_logs;
CREATE POLICY "Admins can read whatsapp logs"
  ON public.whatsapp_delivery_logs FOR SELECT
  TO authenticated
  USING (public.is_admin());
