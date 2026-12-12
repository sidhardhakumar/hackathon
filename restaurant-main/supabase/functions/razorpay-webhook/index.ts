import { parseBody, paymentEndpoint, paymentIdPattern, rawBody, reconcilePayment,
  RequestError, secret, signatureValid } from '../_shared/razorpay.ts';

const events = new Set(['payment.captured', 'payment.failed', 'refund.processed']);

Deno.serve(paymentEndpoint(async (request) => {
  const raw = await rawBody(request);
  if (!await signatureValid(raw, request.headers.get('X-Razorpay-Signature'), secret('RAZORPAY_WEBHOOK_SECRET'))) {
    throw new RequestError(403, 'Invalid webhook signature');
  }
  const event = parseBody(raw);
  if (!events.has(event.event)) return { accepted: true };
  const eventId = request.headers.get('X-Razorpay-Event-Id');
  const paymentId = event.event === 'refund.processed'
    ? event.payload?.refund?.entity?.payment_id
    : event.payload?.payment?.entity?.id;
  if (!eventId || eventId.length > 128 || typeof paymentId !== 'string' || !paymentIdPattern.test(paymentId)) {
    throw new RequestError(400, 'Invalid event identifiers');
  }
  const state = await reconcilePayment(paymentId, undefined, eventId);
  if (state === 'pending') throw new RequestError(503, 'Gateway update pending');
  return { accepted: true };
}, false));
