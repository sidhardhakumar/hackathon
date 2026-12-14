import { database, gateway, orderIdPattern, parseBody, paymentEndpoint, rawBody,
  razorpayKey, razorpayMode, RequestError, uuidPattern } from '../_shared/razorpay.ts';

Deno.serve(paymentEndpoint(async (request) => {
  const { orderId, accessToken, splitId, mode = 'test' } = parseBody(await rawBody(request));
  if (typeof orderId !== 'string' || !uuidPattern.test(orderId)
      || (splitId != null && (typeof splitId !== 'string' || !uuidPattern.test(splitId)))
      || typeof accessToken !== 'string' || !/^[a-f0-9]{64}$/.test(accessToken)) {
    throw new RequestError(400, 'Invalid order access');
  }
  if (mode !== razorpayMode()) throw new RequestError(409, 'Checkout configuration mismatch');
  const key = razorpayKey();
  const db = database();
  const { data, error } = await db.rpc('reserve_razorpay_order', {
    p_order_id: orderId, p_token: accessToken, p_split_id: splitId ?? null,
  });
  if (error?.code === '42501') throw new RequestError(403, 'Order unavailable');
  if (error || !data) throw new RequestError(503, 'Payment reservation unavailable');

  if (data.gateway_order_id) {
    return { key, gatewayOrderId: data.gateway_order_id, amount: data.amount, currency: 'INR' };
  }
  if (!data.created) throw new RequestError(409, 'Payment reservation is being reconciled');

  const created = await gateway('orders', {
    amount: data.amount, currency: 'INR', receipt: data.receipt, partial_payment: false,
  });
  if (!orderIdPattern.test(created.id) || created.amount !== data.amount
      || created.currency !== 'INR' || created.receipt !== data.receipt) {
    throw new RequestError(502, 'Gateway order needs reconciliation');
  }
  const linked = await db.rpc('link_razorpay_order', { p_receipt: data.receipt, p_gateway_order: created.id });
  if (linked.error) throw new RequestError(503, 'Payment reservation is being reconciled');
  return { key, gatewayOrderId: created.id, amount: data.amount, currency: 'INR' };
}));
