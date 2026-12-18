import { useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { supabase } from '@/lib/supabase';
import { fetchOrderDetails } from '@/lib/orders';
import { getOrderAccessToken } from '@/lib/crypto';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import type { Order, OrderItem, OrderStatus } from '@/lib/types';
import { formatCurrency, timeAgo } from '@/lib/format';
import {
  CheckCircle2, ChefHat, Bell, Utensils, Clock,
  Receipt, Home,
} from 'lucide-react';
import LiveOrderTracker from '@/components/LiveOrderTracker';
import { getLatestSyncedOrderStatus, subscribeOrderStatusUpdates } from '@/lib/orderSync';

const statusSteps: { key: OrderStatus; label: string; icon: typeof CheckCircle2 }[] = [
  { key: 'received', label: 'Order Received', icon: CheckCircle2 },
  { key: 'preparing', label: 'Preparing', icon: ChefHat },
  { key: 'ready', label: 'Ready to Serve', icon: Bell },
  { key: 'served', label: 'Served', icon: Utensils },
];

export default function TrackOrder() {
  const { orderId } = useParams<{ orderId: string }>();
  const navigate = useNavigate();
  const { isStaff } = useAuth();
  const { t } = useLanguage();
  const [order, setOrder] = useState<Order | null>(null);
  const [orderItems, setOrderItems] = useState<OrderItem[]>([]);
  const [history, setHistory] = useState<{ status: string; recorded_at: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncedDemoStatus, setSyncedDemoStatus] = useState<OrderStatus>(
    () => getLatestSyncedOrderStatus(undefined, 1) ?? 'received'
  );

  useEffect(() => {
    return subscribeOrderStatusUpdates((event) => {
      if (orderId && event.orderId === orderId) {
        setOrder((prev) => (prev ? { ...prev, status: event.status } : prev));
      } else if (order && event.tableNumber === order.table_id) {
        setOrder((prev) => (prev ? { ...prev, status: event.status } : prev));
      } else if (!orderId) {
        setSyncedDemoStatus(event.status);
      }
    });
  }, [orderId, order?.table_id]);

  useEffect(() => {
    if (!orderId) {
      setLoading(false);
      return;
    }
    let mounted = true;
    let refreshing = false;

    const refresh = async () => {
      if (refreshing || document.hidden) return;
      refreshing = true;
      try {
        const token = getOrderAccessToken(orderId);
        const [details, events] = await Promise.all([
          fetchOrderDetails(orderId, token),
          supabase.rpc('get_order_history', { p_order_id: orderId, p_token: token ?? null }),
        ]);
        if (!mounted) return;
        if (details) {
          setOrder(details.order);
          setOrderItems(details.items);
        }
        if (!events.error && Array.isArray(events.data)) setHistory(events.data);
      } finally {
        refreshing = false;
        if (mounted) setLoading(false);
      }
    };

    void refresh();

    // Poll every 4s for live status updates (anon callers do not have direct table SELECT).
    const poll = window.setInterval(() => { void refresh(); }, 4000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);

    // Staff sessions also receive instant Realtime updates.
    const channel = isStaff
      ? supabase
          .channel(`order-${orderId}`)
          .on('postgres_changes',
            { event: 'UPDATE', schema: 'public', table: 'orders', filter: `id=eq.${orderId}` },
            () => { void refresh(); }
          )
          .subscribe()
      : null;

    return () => {
      mounted = false;
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [orderId, isStaff]);

  if (loading) {
    return (
      <div className="pt-20 min-h-screen flex items-center justify-center">
        <div className="w-12 h-12 rounded-full border-4 border-zinc-200 dark:border-zinc-800 border-t-brand-500 animate-spin" />
      </div>
    );
  }

  if (!orderId) {
    return (
      <div className="pt-20 min-h-screen">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="text-center mb-8">
            <h1 className="font-display text-3xl font-bold text-zinc-900 dark:text-white">
              {t('track_title')}
            </h1>
            <p className="text-zinc-500 dark:text-zinc-400 mt-1">
              Live Order Status Preview · Ticket #2048
            </p>
          </div>
          <LiveOrderTracker status={syncedDemoStatus} ticketLabel="Ticket #2048" showDemoControls={false} />
        </div>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="pt-20 min-h-screen flex items-center justify-center text-center px-4">
        <div>
          <p className="text-zinc-500 dark:text-zinc-400 mb-4">Order not found.</p>
          <Link to="/menu" className="text-brand-500 underline">Back to menu</Link>
        </div>
      </div>
    );
  }

  const isCancelled = (order.status as string) === 'cancelled';
  const currentStepIndex = Math.max(0, statusSteps.findIndex((s) => s.key === order.status));

  return (
    <div className="pt-20 min-h-screen">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="text-center mb-8"
        >
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-brand-500/10 text-brand-500 text-sm font-medium mb-3">
            <Clock className="w-4 h-4" />
            Ordered {timeAgo(order.created_at)}
          </div>
          <h1 className="font-display text-3xl font-bold text-zinc-900 dark:text-white">
            {t('track_title')}
          </h1>
          <p className="text-zinc-500 dark:text-zinc-400 mt-1">
            Table {order.table_id} · {order.customer_name}
          </p>
        </motion.div>

        {isCancelled && (
          <div className="mb-6 rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-4 text-center text-sm font-medium text-rose-600 dark:text-rose-400">
            This order was cancelled. Please speak to our staff if you have any questions.
          </div>
        )}

        {history.length > 0 && (
          <section className="mb-6 rounded-xl border border-zinc-200 dark:border-zinc-800 p-4">
            <h2 className="font-semibold">{t('order_history')}</h2>
            <ol className="mt-2 space-y-1 text-sm">
              {history.map((event, index) => (
                <li className="flex flex-wrap justify-between gap-2" key={index}>
                  <span>{event.status === 'done' ? t('order_done')
                    : event.status === 'cancelled' ? t('order_cancelled')
                    : statusSteps.find((step) => step.key === event.status)?.label}</span>
                  <time dateTime={event.recorded_at}>{new Date(event.recorded_at).toLocaleString()}</time>
                </li>
              ))}
            </ol>
          </section>
        )}

        {/* Status tracker */}
        {!isCancelled && (
          <div className="mb-6">
            <LiveOrderTracker
              status={order.status}
              ticketLabel={`Ticket #${order.id.slice(0, 4).toUpperCase()}`}
              showDemoControls={false}
            />
          </div>
        )}

        {/* Order details */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
          className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800 mb-6"
        >
          <h3 className="font-semibold text-zinc-900 dark:text-white mb-4">{t('track_details')}</h3>
          <div className="space-y-3">
            {Object.values(
              orderItems.reduce<Record<string, { name: string; quantity: number; price: number }>>((acc, item) => {
                const key = item.name;
                if (!acc[key]) {
                  acc[key] = { name: item.name, quantity: 0, price: item.price };
                }
                acc[key].quantity += item.quantity;
                return acc;
              }, {})
            ).map((item) => (
              <div key={item.name} className="flex justify-between items-center text-sm">
                <div>
                  <span className="font-medium text-zinc-900 dark:text-white">{item.name}</span>
                  <span className="text-zinc-400 ml-2">× {item.quantity}</span>
                </div>
                <span className="text-zinc-600 dark:text-zinc-300 tabular-nums">
                  {formatCurrency(item.price * item.quantity)}
                </span>
              </div>
            ))}
          </div>
          {order.special_instructions && (
            <div className="mt-4 pt-4 border-t border-zinc-200 dark:border-zinc-800">
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-1">Special Instructions</p>
              <p className="text-sm text-zinc-700 dark:text-zinc-300">{order.special_instructions}</p>
            </div>
          )}
          <div className="mt-4 pt-4 border-t border-zinc-200 dark:border-zinc-800 space-y-1.5 text-sm">
            <div className="flex justify-between text-zinc-500 dark:text-zinc-400">
              <span>Subtotal</span><span>{formatCurrency(order.subtotal)}</span>
            </div>
            <div className="flex justify-between text-zinc-500 dark:text-zinc-400">
              <span>GST (5%)</span><span>{formatCurrency(order.gst)}</span>
            </div>
            <div className="flex justify-between font-bold text-zinc-900 dark:text-white text-base">
              <span>Grand Total</span><span className="text-brand-500">{formatCurrency(order.grand_total)}</span>
            </div>
          </div>
        </motion.div>

        {/* Action buttons */}
        {(() => {
          const isBillAvailable = order.status === 'served' || order.status === 'done';
          return (
            <div className="space-y-3">
              {order.status !== 'cancelled' && !isBillAvailable && (
                <div
                  role="status"
                  className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 px-4 py-3 text-sm text-zinc-600 dark:text-zinc-300 text-center"
                >
                  Bill will be enabled once all ordered items are served.
                </div>
              )}
              <div className="flex flex-col sm:flex-row gap-3">
                {order.status !== 'cancelled' && (order.payment_status === 'pending' || order.payment_status === 'partially_paid') && (
                  <button
                    type="button"
                    disabled={!isBillAvailable}
                    onClick={async () => {
                      const { error: rpcErr } = await supabase.rpc('generate_order_bill', {
                        p_order_id: order.id,
                        p_token: getOrderAccessToken(order.id) ?? null,
                      });
                      if (rpcErr && rpcErr.code !== 'PGRST202') {
                        console.warn('generate_order_bill:', rpcErr.message);
                      }
                      navigate(`/bill/${order.id}`);
                    }}
                    className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-gradient-to-r from-brand-500 to-brand-600 text-white font-semibold shadow-lg shadow-brand-500/30 hover:scale-[1.02] transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
                  >
                    <Receipt className="w-5 h-5" />
                    {t('track_view_bill')}
                  </button>
                )}
                {isBillAvailable && (order.payment_status === 'paid' || order.payment_status === 'refunded') && (
                  <Link
                    to={`/bill/${order.id}`}
                    className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-emerald-500 text-white font-semibold hover:scale-[1.02] transition-all"
                  >
                    <Receipt className="w-5 h-5" />
                    {t('track_view_bill')}
                  </Link>
                )}
                <Link
                  to="/menu"
                  className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 font-semibold hover:bg-zinc-200 dark:hover:bg-zinc-700 transition"
                >
                  <Home className="w-5 h-5" />
                  {t('track_back_menu')}
                </Link>
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
