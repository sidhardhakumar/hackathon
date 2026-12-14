import { adminSession } from '../_shared/adminSession.ts';
import { database, parseBody, paymentEndpoint, rawBody, RequestError, secret, signatureValid } from '../_shared/razorpay.ts';

interface Job {
  id: string;
  kind: string;
  lease: string;
  recipient: string | null;
  message: string;
}

interface Provider {
  name: 'stub' | 'whatsapp';
  send(job: Job): Promise<boolean>;
}

const stubProvider: Provider = { name: 'stub', send: () => Promise.resolve(true) };

const whatsappProvider: Provider = {
  name: 'whatsapp',
  async send(job) {
    if (!job.recipient || !/^[1-9][0-9]{9,14}$/.test(job.recipient)) return false;
    const phoneId = secret('WHATSAPP_PHONE_NUMBER_ID');
    const version = secret('WHATSAPP_GRAPH_VERSION');
    if (!/^\d{5,30}$/.test(phoneId) || !/^v\d{1,3}\.0$/.test(version)) return false;

    const response = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + secret('WHATSAPP_ACCESS_TOKEN'), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: job.recipient,
        type: 'template',
        template: {
          name: 'spicy_spoon_' + job.kind,
          language: { code: 'en' },
          components: [{ type: 'body', parameters: [{ type: 'text', text: job.message }] }],
        },
      }),
      signal: AbortSignal.timeout(8000),
    });
    await response.body?.cancel();
    return response.ok;
  },
};

Deno.serve(paymentEndpoint(async (request) => {
  const raw = await rawBody(request);
  const workerSignature = request.headers.get('X-Spicy-Worker-Signature');
  if (workerSignature) {
    if (!await signatureValid(raw, workerSignature, secret('NOTIFICATION_CRON_SECRET'))) {
      throw new RequestError(403, 'Invalid scheduler signature');
    }
    const { issuedAt } = parseBody(raw);
    if (!Number.isSafeInteger(issuedAt) || Math.abs(Date.now() / 1000 - issuedAt) > 90) {
      throw new RequestError(403, 'Scheduler request expired');
    }
  } else {
    const client = await adminSession(request);
    const { action } = parseBody(raw);
    if (action !== 'daily_summary') throw new RequestError(400, 'Invalid notification action');
    const queued = await client.rpc('queue_admin_summary');
    if (queued.error) throw new RequestError(503, 'Notification unavailable');
  }

  const configuredProvider = Deno.env.get('WHATSAPP_PROVIDER') ?? 'stub';
  if (configuredProvider !== 'stub' && configuredProvider !== 'whatsapp') {
    throw new RequestError(503, 'Notification provider unavailable');
  }
  const provider = configuredProvider === 'stub' ? stubProvider : whatsappProvider;
  const db = database();
  const jobs = await db.rpc('claim_admin_notifications');
  if (jobs.error) throw new RequestError(503, 'Notification queue unavailable');

  await Promise.all((jobs.data as Job[]).map(async (job) => {
    let delivered = false;
    try {
      delivered = await provider.send(job);
    } catch {
      // Keep the recipient, credentials and provider response out of logs.
    }
    await db.rpc('finish_admin_notification', {
      p_id: job.id, p_lease: job.lease, p_provider: provider.name, p_delivered: delivered,
    });
  }));
  return { queued: !workerSignature };
}));
