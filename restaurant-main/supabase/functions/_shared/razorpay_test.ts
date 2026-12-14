import { razorpayMode, signatureValid, validateRazorpayKey } from './razorpay.ts';

Deno.test('HMAC verification authenticates the raw input bytes', async () => {
  const encoder = new TextEncoder();
  const secret = 'key';
  const signature = 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8';
  const message = 'The quick brown fox jumps over the lazy dog';
  if (!await signatureValid(encoder.encode(message), signature, secret)) {
    throw new Error('Expected the known HMAC-SHA256 vector to pass');
  }
  if (await signatureValid(encoder.encode(message + '\n'), signature, secret)) {
    throw new Error('Expected a byte change to invalidate the signature');
  }
  if (await signatureValid(encoder.encode(message), 'malformed', secret)) {
    throw new Error('Expected malformed signatures to be rejected');
  }
});

Deno.test('Razorpay requires explicit live mode and matching key IDs', () => {
  if (razorpayMode('test') !== 'test' || razorpayMode('live') !== 'live') throw new Error('Invalid mode mapping');
  validateRazorpayKey('rzp_test_Fixture', 'test');
  validateRazorpayKey('rzp_live_Fixture', 'live');
  for (const [key, mode] of [
    ['rzp_live_Fixture', 'test'], ['rzp_test_Fixture', 'live'], ['invalid', 'live'],
  ] as const) {
    let rejected = false;
    try { validateRazorpayKey(key, mode); } catch { rejected = true; }
    if (!rejected) throw new Error('Accepted an invalid or cross-environment key ID');
  }
});
