import { supabase } from '@/lib/supabase';

interface CheckoutResult {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface CheckoutOptions {
  key: string;
  order_id: string;
  name: string;
  amount: number;
  currency: string;
  handler: (result: CheckoutResult) => void;
  modal: { ondismiss: () => void };
}

type Checkout = new (options: CheckoutOptions) => { open: () => void };

declare global {
  interface Window {
    Razorpay?: Checkout;
  }
}

async function checkoutConstructor(): Promise<Checkout> {
  if (window.Razorpay) return window.Razorpay;
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const finish = (loaded: boolean) => {
      window.clearTimeout(timeout);
      script.remove();
      if (loaded) resolve();
      else reject(new Error('Checkout unavailable'));
    };
    const timeout = window.setTimeout(() => finish(false), 10000);
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    document.head.append(script);
  });
  if (!window.Razorpay) throw new Error('Checkout unavailable');
  return window.Razorpay;
}

export const liveCheckout = import.meta.env.VITE_RAZORPAY_MODE === 'live';

export async function openCheckout(orderId: string, accessToken: string, splitId?: string) {
  const Razorpay = await checkoutConstructor();
  const mode = liveCheckout ? 'live' : 'test';
  const { data, error } = await supabase.functions.invoke('create-payment-order', {
    body: { orderId, accessToken, splitId, mode },
  });
  if (error || typeof data?.key !== 'string' || !data.key.startsWith(`rzp_${mode}_`) || !data?.gatewayOrderId) {
    throw new Error('Checkout unavailable');
  }

  const result = await new Promise<CheckoutResult | null>((resolve) => {
    new Razorpay({
      key: data.key, order_id: data.gatewayOrderId, name: 'Spicy Spoon',
      amount: data.amount, currency: 'INR', handler: resolve,
      modal: { ondismiss: () => resolve(null) },
    }).open();
  });
  if (!result) return false;
  if (result.razorpay_order_id !== data.gatewayOrderId) throw new Error('Invalid payment response');

  const verification = await supabase.functions.invoke('verify-payment', {
    body: {
      gatewayOrderId: data.gatewayOrderId, paymentId: result.razorpay_payment_id,
      signature: result.razorpay_signature,
    },
  });
  if (verification.error) throw new Error('Verification pending');
  return true;
}
