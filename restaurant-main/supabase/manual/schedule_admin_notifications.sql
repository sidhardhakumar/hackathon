-- Enable pg_cron and pg_net. Store the function URL in Vault with the name
-- spicy_notification_url and the same Edge scheduler secret as spicy_notification_cron.
-- The worker checks a signature on the exact JSON text sent by pg_net.
SELECT cron.schedule('spicy-spoon-notification-worker', '* * * * *', $job$
  WITH args AS (SELECT jsonb_build_object('issuedAt',extract(epoch FROM now())::bigint) AS body)
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='spicy_notification_url'),
    body := args.body,
    headers := jsonb_build_object('Content-Type','application/json','X-Spicy-Worker-Signature',
      encode(extensions.hmac(args.body::text,
        (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='spicy_notification_cron'),
        'sha256'),'hex'))
  ) FROM args;
$job$);

SELECT cron.schedule('spicy-spoon-daily-summary', '30 16 * * *', $job$
  INSERT INTO private_security.notification_outbox(kind,event_key)
  VALUES('daily_summary', ((now() AT TIME ZONE 'Asia/Kolkata')::date)::text)
  ON CONFLICT DO NOTHING;
$job$);
