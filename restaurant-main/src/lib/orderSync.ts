import type { OrderStatus } from '@/lib/types';

export interface OrderSyncEvent {
  orderId?: string;
  tableNumber: number;
  status: OrderStatus;
  updatedAt: number;
}

const STORAGE_KEY = 'restaurant_live_order_sync_v1';
const CHANNEL_NAME = 'restaurant_order_sync';
const CUSTOM_EVENT = 'restaurant:order-sync';

function readStore(): Record<string, OrderSyncEvent> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, OrderSyncEvent>) : {};
  } catch {
    return {};
  }
}

function writeStore(store: Record<string, OrderSyncEvent>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota errors
  }
}

export function publishOrderStatusUpdate(event: Omit<OrderSyncEvent, 'updatedAt'>): void {
  const payload: OrderSyncEvent = { ...event, updatedAt: Date.now() };
  const store = readStore();
  if (payload.orderId) {
    store[`order:${payload.orderId}`] = payload;
  }
  store[`table:${payload.tableNumber}`] = payload;
  writeStore(store);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CUSTOM_EVENT, { detail: payload }));
    if ('BroadcastChannel' in window) {
      try {
        const ch = new BroadcastChannel(CHANNEL_NAME);
        ch.postMessage(payload);
        ch.close();
      } catch {
        // Ignore BroadcastChannel errors
      }
    }
  }
}

export function getLatestSyncedOrderStatus(
  orderId?: string,
  tableNumber?: number
): OrderStatus | null {
  const store = readStore();
  const byOrder = orderId ? store[`order:${orderId}`] : undefined;
  const byTable = tableNumber != null ? store[`table:${tableNumber}`] : undefined;
  const latest =
    byOrder && byTable
      ? byOrder.updatedAt >= byTable.updatedAt
        ? byOrder
        : byTable
      : byOrder ?? byTable;
  return latest?.status ?? null;
}

export function subscribeOrderStatusUpdates(
  onUpdate: (event: OrderSyncEvent) => void
): () => void {
  const handleCustom = (e: Event) => {
    const detail = (e as CustomEvent<OrderSyncEvent>).detail;
    if (detail) onUpdate(detail);
  };

  const handleStorage = (e: StorageEvent) => {
    if (e.key !== STORAGE_KEY || !e.newValue) return;
    try {
      const store = JSON.parse(e.newValue) as Record<string, OrderSyncEvent>;
      const values = Object.values(store);
      if (values.length > 0) {
        values.sort((a, b) => b.updatedAt - a.updatedAt);
        onUpdate(values[0]);
      }
    } catch {
      // Ignore parse errors
    }
  };

  let bc: BroadcastChannel | null = null;
  if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
    try {
      bc = new BroadcastChannel(CHANNEL_NAME);
      bc.onmessage = (e) => {
        if (e.data) onUpdate(e.data as OrderSyncEvent);
      };
    } catch {
      bc = null;
    }
  }

  window.addEventListener(CUSTOM_EVENT, handleCustom);
  window.addEventListener('storage', handleStorage);

  return () => {
    window.removeEventListener(CUSTOM_EVENT, handleCustom);
    window.removeEventListener('storage', handleStorage);
    if (bc) bc.close();
  };
}
