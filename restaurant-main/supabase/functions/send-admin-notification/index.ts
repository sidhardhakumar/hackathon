import { createClient } from 'npm:@supabase/supabase-js@2.57.4';

const encoder = new TextEncoder();

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function secret(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new RequestError(503, 'Notification service unavailable');
  return value;
}

function database() {
  return createClient(secret('SUPABASE_URL'), secret('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function signatureValid(payload: Uint8Array<ArrayBuffer>, signature: unknown, key: string) {
  if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const bytes = Uint8Array.from(signature.match(/../g) ?? [], (part) => Number.parseInt(part, 16));
  const hmac = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', hmac, bytes, payload);
}

async function rawBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError(400, 'Missing body');
  const buffer = new Uint8Array(65536);
  let offset = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return buffer.slice(0, offset);
    if (offset + value.length > buffer.length) {
      await reader.cancel();
      throw new RequestError(413, 'Payload too large');
    }
    buffer.set(value, offset);
    offset += value.length;
  }
}

function parseBody(buffer: Uint8Array) {
  try {
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
    if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error();
    return body;
  } catch {
    throw new RequestError(400, 'Invalid JSON');
  }
}

function paymentEndpoint(
  action: (request: Request) => Promise<Record<string, unknown>>, browser = true,
) {
  return async (request: Request) => {
    const headers = new Headers({
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    });
    try {
      const origin = request.headers.get('Origin');
      if (browser && origin) {
        if (origin !== secret('APP_ORIGIN')) throw new RequestError(403, 'Origin unavailable');
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Access-Control-Allow-Headers', 'authorization, apikey, content-type, x-client-info');
        headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
      }
      if (browser && request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (request.method !== 'POST') throw new RequestError(405, 'Method unavailable');
      return new Response(JSON.stringify(await action(request)), { headers });
    } catch (error) {
      const status = error instanceof RequestError ? error.status : 503;
      const message = error instanceof RequestError ? error.message : 'Notification service unavailable';
      return new Response(JSON.stringify({ error: message }), { status, headers });
    }
  };
}

async function adminSession(request: Request) {
  const header = request.headers.get('Authorization');
  if (!header?.startsWith('Bearer ')) throw new RequestError(401, 'Sign in required');
  const client = createClient(secret('SUPABASE_URL'), secret('SUPABASE_ANON_KEY'), {
    global: { headers: { Authorization: header } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const user = await client.auth.getUser(header.slice(7));
  if (user.error || !user.data.user) throw new RequestError(401, 'Sign in required');
  const admin = await client.rpc('is_admin');
  if (admin.error || admin.data !== true) throw new RequestError(403, 'Admin access required');
  return client;
}

interface Job {
  id: string;
  kind: string;
  lease: string;
  recipient: string | null;
  message: string;
}

interface Provider {
  name: 'stub' | 'whatsapp' | 'twilio';
  send(job: Job): Promise<boolean>;
}

const stubProvider: Provider = { name: 'stub', send: () => Promise.resolve(true) };

function formatWhatsAppNumber(raw: string): string {
  const digits = raw.replace(/^whatsapp:/, '').replace(/^\+/, '').replace(/\s+/g, '');
  const normalized = digits.length === 10 ? `91${digits}` : digits;
  return `whatsapp:+${normalized}`;
}

const twilioProvider: Provider = {
  name: 'twilio',
  async send(job) {
    const sid = Deno.env.get('TWILIO_ACCOUNT_SID')?.trim();
    const token = Deno.env.get('TWILIO_AUTH_TOKEN')?.trim();
    if (!sid || !token) return false;
    const rawFrom = (Deno.env.get('TWILIO_WHATSAPP_FROM') || '+14155238886').trim();
    const from = formatWhatsAppNumber(rawFrom);
    const rawTo = (job.recipient || Deno.env.get('WHATSAPP_ADMIN_PHONE') || '').trim();
    if (!rawTo) return false;
    const to = formatWhatsAppNumber(rawTo);

    const form = new URLSearchParams({ From: from, To: to, Body: job.message });
    const auth = btoa(`${sid}:${token}`);
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      const errText = await response.text();
      console.error('send-admin-notification Twilio error:', response.status, errText);
    } else {
      await response.body?.cancel();
    }
    return response.ok;
  },
};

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

  const hasTwilio = Boolean(Deno.env.get('TWILIO_ACCOUNT_SID')?.trim() && Deno.env.get('TWILIO_AUTH_TOKEN')?.trim());
  const configuredProvider = Deno.env.get('WHATSAPP_PROVIDER') ?? (hasTwilio ? 'twilio' : 'stub');
  if (configuredProvider !== 'stub' && configuredProvider !== 'whatsapp' && configuredProvider !== 'twilio') {
    throw new RequestError(503, 'Notification provider unavailable');
  }
  const provider =
    configuredProvider === 'twilio'
      ? twilioProvider
      : configuredProvider === 'whatsapp'
        ? whatsappProvider
        : stubProvider;
  const db = database();
  const jobs = await db.rpc('claim_admin_notifications');
  if (jobs.error) throw new RequestError(503, 'Notification queue unavailable');

  await Promise.all((jobs.data as Job[]).map(async (job) => {
    let delivered = false;
    try {
      delivered = await provider.send(job);
    } catch (err) {
      console.error('send-admin-notification provider error:', (err as Error).message);
    }
    await db.rpc('finish_admin_notification', {
      p_id: job.id, p_lease: job.lease, p_provider: provider.name, p_delivered: delivered,
    });
  }));
  return { queued: !workerSignature };
}));
