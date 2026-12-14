import { createClient } from 'npm:@supabase/supabase-js@2.57.4';

const encoder = new TextEncoder();
export const orderIdPattern = /^order_[A-Za-z0-9]{1,40}$/;
export const paymentIdPattern = /^pay_[A-Za-z0-9]{1,40}$/;
export const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function secret(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new RequestError(503, 'Payment service unavailable');
  return value;
}

export function razorpayMode(configured = Deno.env.get('RAZORPAY_MODE')): 'test' | 'live' {
  if (configured === undefined || configured === 'test') return 'test';
  if (configured === 'live') return 'live';
  throw new RequestError(503, 'Invalid payment configuration');
}

export function validateRazorpayKey(key: string, mode: 'test' | 'live'): string {
  if (!new RegExp(`^rzp_${mode}_[a-zA-Z0-9]+$`).test(key)) {
    throw new RequestError(503, 'Invalid payment configuration');
  }
  return key;
}

export function razorpayKey(): string {
  return validateRazorpayKey(secret('RAZORPAY_KEY_ID'), razorpayMode());
}

export function database() {
  return createClient(secret('SUPABASE_URL'), secret('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function signatureValid(payload: Uint8Array<ArrayBuffer>, signature: unknown, key: string) {
  if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const bytes = Uint8Array.from(signature.match(/../g) ?? [], (part) => Number.parseInt(part, 16));
  const hmac = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', hmac, bytes, payload);
}

export async function rawBody(request: Request) {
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

export function parseBody(buffer: Uint8Array) {
  try {
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
    if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error();
    return body;
  } catch {
    throw new RequestError(400, 'Invalid JSON');
  }
}

export function paymentEndpoint(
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
      const message = error instanceof RequestError ? error.message : 'Payment service unavailable';
      return new Response(JSON.stringify({ error: message }), { status, headers });
    }
  };
}

export async function gateway(resource: string, body?: Record<string, unknown>) {
  const authorization = 'Basic ' + btoa(razorpayKey() + ':' + secret('RAZORPAY_KEY_SECRET'));
  const response = await fetch('https://api.razorpay.com/v1/' + resource, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new RequestError(502, 'Gateway request needs reconciliation');
  }
  return response.json();
}

export async function reconcilePayment(paymentId: string, expectedOrder?: string, eventId?: string) {
  const payment = await gateway('payments/' + paymentId);
  if (payment.id !== paymentId || typeof payment.order_id !== 'string'
      || !orderIdPattern.test(payment.order_id) || (expectedOrder && payment.order_id !== expectedOrder)
      || !Number.isSafeInteger(payment.amount) || payment.amount <= 0
      || payment.currency !== 'INR' || !Number.isSafeInteger(payment.amount_refunded)) {
    throw new RequestError(409, 'Gateway payment mismatch');
  }
  const state = payment.status === 'failed' ? 'failed'
    : payment.status === 'captured' || payment.status === 'refunded' ? 'paid' : null;
  if (!state) return 'pending';

  const { data, error } = await database().rpc('reconcile_razorpay_payment', {
    p_gateway_order: payment.order_id, p_gateway_payment: paymentId, p_amount: payment.amount,
    p_refunded: payment.amount_refunded, p_state: state, p_event_id: eventId ?? null,
  });
  if (error) throw new RequestError(503, 'Payment reconciliation pending');
  return data;
}
