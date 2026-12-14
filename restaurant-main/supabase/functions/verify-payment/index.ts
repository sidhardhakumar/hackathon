import { orderIdPattern, parseBody, paymentEndpoint, paymentIdPattern, rawBody,
  reconcilePayment, RequestError, secret, signatureValid } from '../_shared/razorpay.ts';

Deno.serve(paymentEndpoint(async (request) => {
  const { gatewayOrderId, paymentId, signature } = parseBody(await rawBody(request));
  if (typeof gatewayOrderId !== 'string' || !orderIdPattern.test(gatewayOrderId)
      || typeof paymentId !== 'string' || !paymentIdPattern.test(paymentId)) {
    throw new RequestError(400, 'Invalid payment identifiers');
  }
  const message = new TextEncoder().encode(gatewayOrderId + '|' + paymentId);
  if (!await signatureValid(message, signature, secret('RAZORPAY_KEY_SECRET'))) {
    throw new RequestError(403, 'Invalid payment signature');
  }
  return { state: await reconcilePayment(paymentId, gatewayOrderId) };
}));
