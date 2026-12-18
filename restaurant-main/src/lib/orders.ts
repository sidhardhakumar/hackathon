import { supabase } from '@/lib/supabase';
import {
  encryptPayloadWithPublicKey,
  isWebCryptoAvailable,
  type E2EEEnvelope,
} from '@/lib/crypto';
import type { Order, OrderItem } from '@/lib/types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OrderDetails {
  order: Order;
  items: OrderItem[];
}

/** Fetch a single order and its items via the security-definer RPC (requires token or staff login). */
export async function fetchOrderDetails(
  orderId: string,
  accessToken?: string | null
): Promise<OrderDetails | null> {
  if (!UUID_RE.test(orderId)) return null;

  const { data, error } = await supabase.rpc('get_order_details', {
    p_order_id: orderId,
    p_access_token: accessToken ?? null,
  });

  if (error) {
    console.error('fetchOrderDetails RPC error:', {
      orderId,
      code: error.code,
      message: error.message,
      details: error.details,
      hint: error.hint,
    });
  }

  const payload = data as Partial<OrderDetails> | null;
  if (!error && payload?.order) {
    return {
      order: payload.order,
      items: Array.isArray(payload.items) ? payload.items : [],
    };
  }

  // Fallback direct query if get_order_details RPC returns null or errors
  const { data: fallbackOrder, error: fallbackError } = await supabase
    .from('orders')
    .select(
      'id, table_id, customer_name, status, payment_status, payment_method, subtotal, gst, grand_total, special_instructions, created_at, order_items(id, order_id, name, quantity, price)'
    )
    .eq('id', orderId)
    .maybeSingle();

  if (fallbackError) {
    console.error('fetchOrderDetails fallback error:', {
      orderId,
      code: fallbackError.code,
      message: fallbackError.message,
    });
    return null;
  }

  if (!fallbackOrder) return null;

  const { order_items, ...orderFields } = fallbackOrder as Order & { order_items?: OrderItem[] };
  return {
    order: orderFields as Order,
    items: Array.isArray(order_items) ? order_items : [],
  };
}

/**
 * Encrypt sensitive fields in-browser with the Admin's RSA-OAEP public key when configured.
 * Returns null if no Admin E2EE keypair has been initialized yet (server pgcrypto still encrypts at rest).
 */
export async function encryptForAdminIfConfigured(
  payload: Record<string, unknown>
): Promise<E2EEEnvelope | null> {
  if (!isWebCryptoAvailable()) return null;

  try {
    const { data: pubKey, error } = await supabase.rpc('get_e2ee_public_key');
    if (error || typeof pubKey !== 'string' || !pubKey) return null;
    return await encryptPayloadWithPublicKey(pubKey, payload);
  } catch {
    return null;
  }
}

export async function getBillRealtimeTopic(accessToken: string): Promise<string | null> {
  if (!isWebCryptoAvailable() || !/^[a-f0-9]{64}$/.test(accessToken)) return null;
  const encoder = new TextEncoder();
  const sha256 = async (value: string) => Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');
  const topicHash = await sha256('spicy-bill:' + await sha256(accessToken));
  return 'bill:' + topicHash;
}
