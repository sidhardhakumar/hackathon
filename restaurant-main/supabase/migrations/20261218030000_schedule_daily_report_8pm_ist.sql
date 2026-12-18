-- Schedule daily-ai-report Edge Function at 8:00 PM IST (14:30 UTC) every day
-- Uses pg_cron + pg_net if available in the database.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
  THEN
    PERFORM cron.unschedule('daily-ai-report-8pm-ist')
    WHERE EXISTS (
      SELECT 1 FROM cron.job WHERE jobname = 'daily-ai-report-8pm-ist'
    );

    PERFORM cron.schedule(
      'daily-ai-report-8pm-ist',
      '30 14 * * *',
      $cron$
      SELECT net.http_post(
        url := current_setting('app.settings.supabase_url', true) || '/functions/v1/daily-ai-report',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', current_setting('app.settings.cron_secret', true)
        ),
        body := '{}'::jsonb
      );
      $cron$
    );
  END IF;
END
$$;
