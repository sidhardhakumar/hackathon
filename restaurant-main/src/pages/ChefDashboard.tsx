import { useLanguage } from '@/context/LanguageContext';
import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { supabase } from '@/lib/supabase';
import { publishOrderStatusUpdate } from '@/lib/orderSync';
import type { Order, OrderItem, OrderStatus } from '@/lib/types';
import { timeAgo, formatCurrency } from '@/lib/format';
import { useToast } from '@/context/ToastContext';
import {
  ChefHat, Clock, Bell, Utensils, CheckCircle2, ArrowRight, Hash, MessageSquare, Lock,
  Flame, ListOrdered, Settings2, AlertTriangle, Volume2,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { Navigate } from 'react-router-dom';

const statusFlow: OrderStatus[] = ['received', 'preparing', 'ready', 'served'];

const statusConfig: Record<Exclude<OrderStatus, 'cancelled'>, { label: string; color: string; icon: typeof ChefHat }> = {
  received: { label: 'Received', color: 'bg-sky-500', icon: CheckCircle2 },
  preparing: { label: 'Preparing', color: 'bg-amber-500', icon: ChefHat },
  ready: { label: 'Ready', color: 'bg-emerald-500', icon: Bell },
  served: { label: 'Served', color: 'bg-zinc-500', icon: Utensils },
};

type ChefOrder = Order & {
  items?: OrderItem[];
  fifo_rank?: number | null;
  selected_seats?: number[];
};

interface ChefRequest {
  id: string;
  message: string;
  status: 'open' | 'resolved';
  created_at: string;
}

interface KitchenStatePayload {
  peak_limit: number;
  active_count: number;
  is_peak: boolean;
  active_orders: ChefOrder[];
  served_orders: ChefOrder[];
}

const PAGE_SIZE = 60;

export default function ChefDashboard() {
  const { notify } = useToast();
  const { isStaff, loading: authLoading } = useAuth();
  const { ta } = useLanguage();
  const [activeOrders, setActiveOrders] = useState<ChefOrder[]>([]);
  const [servedOrders, setServedOrders] = useState<ChefOrder[]>([]);
  const [peakLimit, setPeakLimit] = useState(10);
  const [limitInput, setLimitInput] = useState('10');
  const [savingLimit, setSavingLimit] = useState(false);
  const [activeCount, setActiveCount] = useState(0);
  const [isPeak, setIsPeak] = useState(false);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<OrderStatus | 'active'>('active');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [repeatIntervalSec, setRepeatIntervalSec] = useState(60);
  const [chefRequests, setChefRequests] = useState<ChefRequest[]>([]);
  const [requestText, setRequestText] = useState('');
  const [submittingRequest, setSubmittingRequest] = useState(false);
  const lastAlertedRef = useRef<Map<string, number>>(new Map());

  // Coalesce burst Realtime events (e.g. 500 concurrent orders) into batched refreshes
  const refreshTimerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const pendingReloadRef = useRef(false);
  const mountedRef = useRef(true);

  const speakDelayAlert = useCallback((order: ChefOrder) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const msg = `Attention Chef! The order for Table ${order.table_id} has crossed the 10-minute preparation deadline. Please complete it as soon as possible.`;
    const utterance = new SpeechSynthesisUtterance(msg);
    utterance.rate = 1;
    window.speechSynthesis.speak(utterance);
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const DELAY_DEADLINE_MS = 10 * 60 * 1000 + 1000; // 10 minutes + 1 second
  const delayedOrders = activeOrders.filter((o) => {
    if (o.status !== 'received' && o.status !== 'preparing') return false;
    const createdMs = new Date(o.created_at).getTime();
    return Number.isFinite(createdMs) && nowMs - createdMs >= DELAY_DEADLINE_MS;
  });

  useEffect(() => {
    const delayedIds = new Set(delayedOrders.map((o) => o.id));
    for (const id of lastAlertedRef.current.keys()) {
      if (!delayedIds.has(id)) lastAlertedRef.current.delete(id);
    }
    for (const order of delayedOrders) {
      const last = lastAlertedRef.current.get(order.id) ?? 0;
      if (nowMs - last >= repeatIntervalSec * 1000) {
        lastAlertedRef.current.set(order.id, nowMs);
        speakDelayAlert(order);
        notify(`ORDER DELAYED – Table ${order.table_id} – Order #${order.id.slice(0, 8)}`, 'error');
      }
    }
  }, [delayedOrders, nowMs, repeatIntervalSec, speakDelayAlert, notify]);

  const loadOrders = useCallback(async () => {
    if (inFlightRef.current) {
      pendingReloadRef.current = true;
      return;
    }
    inFlightRef.current = true;

    try {
      const { data, error } = await supabase.rpc('get_chef_kitchen_state', {
        p_served_limit: 40,
      });

      if (!mountedRef.current) return;

      if (error || !data) {
        if (error) {
          console.error('Chef orders fetch failed:', {
            code: error.code,
            message: error.message,
            details: error.details,
            hint: error.hint,
          });
        }

        const { data: fallbackOrders, error: fallbackError } = await supabase
          .from('orders')
          .select('id, table_id, customer_name, status, payment_status, payment_method, subtotal, gst, grand_total, special_instructions, created_at, order_items(id, name, quantity, price)')
          .neq('status', 'cancelled')
          .order('created_at', { ascending: true });

        if (!mountedRef.current) return;

        if (fallbackError || !fallbackOrders) {
          const errMsg = fallbackError?.message || error?.message || 'Please retry.';
          notify(`Could not load kitchen orders: ${errMsg}`, 'error');
          return;
        }

        const mapped = (fallbackOrders as (Order & { order_items?: OrderItem[] })[]).map((o) => ({
          ...o,
          items: o.order_items ?? [],
        }));
        const active = mapped.filter((o) => o.status !== 'served' && o.status !== 'done');
        const served = mapped.filter((o) => o.status === 'served' || o.status === 'done').slice(-40).reverse();
        setActiveCount(active.length);
        setActiveOrders(active);
        setServedOrders(served);
        return;
      }

      const state = data as KitchenStatePayload;
      setPeakLimit(state.peak_limit);
      setLimitInput((prev) => (document.activeElement?.id === 'peak-limit-input' ? prev : String(state.peak_limit)));
      setActiveCount(state.active_count);
      setIsPeak(state.is_peak);
      setActiveOrders(Array.isArray(state.active_orders) ? state.active_orders : []);
      setServedOrders(Array.isArray(state.served_orders) ? state.served_orders : []);
    } finally {
      inFlightRef.current = false;
      if (pendingReloadRef.current && mountedRef.current) {
        pendingReloadRef.current = false;
        void loadOrders();
      }
    }
  }, [notify]);

  const scheduleRefresh = useCallback(() => {
    if (refreshTimerRef.current !== null) return;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      void loadOrders();
    }, 350);
  }, [loadOrders]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!isStaff) {
      setLoading(false);
      return;
    }

    (async () => {
      await loadOrders();
      if (mountedRef.current) setLoading(false);
    })();

    const channel = supabase
      .channel('chef-orders')
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'orders' },
        scheduleRefresh
      )
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'order_items' },
        scheduleRefresh
      )
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'kitchen_settings' },
        scheduleRefresh
      )
      .subscribe();

    return () => { void supabase.removeChannel(channel); };
  }, [authLoading, isStaff, loadOrders, scheduleRefresh]);

  const advanceStatus = async (order: ChefOrder) => {
    const currentIdx = statusFlow.indexOf(order.status);
    if (currentIdx === -1 || currentIdx >= statusFlow.length - 1) return;
    const nextStatus = statusFlow[currentIdx + 1] as Exclude<OrderStatus, 'cancelled'>;

    const { error } = await supabase.rpc('advance_order_status', {
      p_order_id: order.id,
    });

    if (error) {
      console.error('advance_order_status failed:', {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
      });
      const msg = error.message || '';
      if (/Peak capacity reached/i.test(msg)) {
        notify('Peak FIFO active: serve earlier queued orders first.', 'error');
        void loadOrders();
      } else {
        notify('Could not update the order. Please sign in again and retry.', 'error');
      }
      return;
    }

    publishOrderStatusUpdate({
      orderId: order.id,
      tableNumber: order.table_id,
      status: nextStatus,
    });
    notify(`Order for Table ${order.table_id} → ${statusConfig[nextStatus].label}`, 'success');
    void loadOrders();
  };

  const handleSavePeakLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number(limitInput);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
      notify('Peak limit must be a whole number between 1 and 500.', 'error');
      return;
    }
    setSavingLimit(true);
    const { error } = await supabase.rpc('set_peak_order_limit', { p_limit: parsed });
    setSavingLimit(false);
    if (error) {
      notify('Could not update peak limit.', 'error');
      return;
    }
    notify(`Peak FIFO threshold set to ${parsed} active orders.`, 'success');
    void loadOrders();
  };

  const filtered: ChefOrder[] =
    filter === 'active'
      ? [...activeOrders, ...servedOrders.filter((o) => !o.completed_at)]
      : filter === 'served'
        ? servedOrders
        : activeOrders.filter((o) => o.status === filter);

  const completeOrder = async (order: ChefOrder) => {
    const { error } = await supabase.rpc('complete_order', { p_order_id: order.id });
    if (error) notify(ta('order_done_error'), 'error');
    else void loadOrders();
  };

  const visibleOrders = filtered.filter((o) => o.payment_status !== 'paid').slice(0, visibleLimit);

  const counts = {
    received: activeOrders.filter((o) => o.status === 'received').length,
    preparing: activeOrders.filter((o) => o.status === 'preparing').length,
    ready: activeOrders.filter((o) => o.status === 'ready').length,
    served: servedOrders.length,
  };

  useEffect(() => {
    if (!isStaff) return;
    (async () => {
      try {
        const { data, error } = await supabase
          .from('chef_requests')
          .select('id, message, status, created_at')
          .order('created_at', { ascending: false })
          .limit(5);
        if (error) {
          console.error('loadChefRequests failed:', {
            code: error.code,
            message: error.message,
            details: error.details,
            hint: error.hint,
          });
          return;
        }
        if (data && mountedRef.current) setChefRequests(data as ChefRequest[]);
      } catch (err) {
        console.error('loadChefRequests exception:', err);
      }
    })();
  }, [isStaff]);

  const requestWords = requestText.trim() ? requestText.trim().split(/\s+/).length : 0;

  const handleSubmitChefRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = requestText.trim();
    if (!trimmed) return;
    if (requestWords > 100) {
      notify('Please keep your request within 100 words.', 'error');
      return;
    }
    setSubmittingRequest(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const { data, error } = await supabase
        .from('chef_requests')
        .insert({
          chef_id: user?.id ?? null,
          chef_email: user?.email ?? null,
          message: trimmed,
        })
        .select('id, message, status, created_at')
        .single();
      if (error || !data) {
        console.error('Chef request insert failed:', { code: error?.code, message: error?.message });
        notify('Could not send request to Admin.', 'error');
        return;
      }
      setChefRequests((prev) => [data as ChefRequest, ...prev].slice(0, 5));
      setRequestText('');
      notify('Request sent to Admin.', 'success');
    } finally {
      setSubmittingRequest(false);
    }
  };

  const loadPercent = Math.min(100, Math.round((activeCount / Math.max(peakLimit, 1)) * 100));

  if (!authLoading && !isStaff) {
    return <Navigate to="/chef/login" replace />;
  }

  return (
    <div className="pt-20 min-h-screen bg-zinc-50 dark:bg-zinc-950">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Delayed Orders Alert Banner */}
        {delayedOrders.length > 0 && (
          <div className="mb-6 space-y-3">
            <div className="flex items-center justify-between text-xs text-rose-700 dark:text-rose-300">
              <span className="font-semibold">
                {delayedOrders.length} Delayed Order{delayedOrders.length > 1 ? 's' : ''} (&gt; 10 min)
              </span>
              <label className="flex items-center gap-2">
                <span>Repeat alert every:</span>
                <select
                  value={repeatIntervalSec}
                  onChange={(e) => setRepeatIntervalSec(Number(e.target.value))}
                  className="rounded-lg bg-rose-100 dark:bg-rose-950/60 px-2 py-1 text-xs font-medium"
                >
                  <option value={30}>30s</option>
                  <option value={60}>60s</option>
                  <option value={120}>2m</option>
                </select>
              </label>
            </div>
            {delayedOrders.map((o) => {
              const elapsedSec = Math.max(0, Math.floor((nowMs - new Date(o.created_at).getTime()) / 1000));
              const delaySec = Math.max(0, elapsedSec - 600);
              const fmt = (s: number) => `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
              return (
                <div
                  key={o.id}
                  role="alert"
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-rose-600 text-white shadow-lg shadow-rose-600/20"
                >
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-sm sm:text-base">
                        ORDER DELAYED – Table {o.table_id} – Order #{o.id.slice(0, 8)}
                      </p>
                      <p className="text-xs text-rose-100 mt-0.5">
                        Elapsed: {fmt(elapsedSec)} · Delayed by: {fmt(delaySec)}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => speakDelayAlert(o)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/20 hover:bg-white/30 text-xs font-semibold shrink-0"
                  >
                    <Volume2 className="w-4 h-4" /> Replay Voice Alert
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Header */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
          <div>
            <h1 className="font-display text-3xl font-bold text-zinc-900 dark:text-white flex items-center gap-3">
              <span className="inline-flex w-11 h-11 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 items-center justify-center">
                <ChefHat className="w-6 h-6 text-white" />
              </span>
              Chef Dashboard
            </h1>
            <p className="text-zinc-500 dark:text-zinc-400 mt-1">Real-time kitchen order display</p>
          </div>
          <div className="flex gap-2 flex-wrap">
            {(['active', 'received', 'preparing', 'ready', 'served'] as const).map((f) => (
              <button
                key={f}
                onClick={() => { setFilter(f); setVisibleLimit(PAGE_SIZE); }}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition ${
                  filter === f
                    ? 'bg-brand-500 text-white'
                    : 'bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800'
                }`}
              >
                {f === 'active' ? 'Active' : statusConfig[f].label}
                {f !== 'active' && counts[f] > 0 && (
                  <span className="ml-1.5 text-xs opacity-70">({counts[f]})</span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Kitchen Capacity & Peak FIFO Mode Banner */}
        <div
          className={`mb-6 rounded-2xl border p-4 transition-colors ${
            isPeak
              ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900'
              : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800'
          }`}
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3 flex-1">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  isPeak ? 'bg-rose-500 text-white' : 'bg-emerald-500/15 text-emerald-500'
                }`}
              >
                {isPeak ? <Flame className="w-5 h-5" /> : <ListOrdered className="w-5 h-5" />}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-sm text-zinc-900 dark:text-white">
                    Kitchen Load: {activeCount} / {peakLimit} active orders
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                      isPeak
                        ? 'bg-rose-500 text-white'
                        : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {isPeak ? 'FIFO Peak Mode Active' : 'Normal Mode'}
                  </span>
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1">
                  {isPeak
                    ? `Peak capacity reached. Serving in strict First-In, First-Out order — the first ${peakLimit} orders are active and newer orders wait in the FIFO queue.`
                    : `FIFO order serving activates automatically when active orders reach ${peakLimit}.`}
                </p>
                <div className="mt-2 h-1.5 w-full max-w-md rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      isPeak ? 'bg-rose-500' : loadPercent >= 75 ? 'bg-amber-500' : 'bg-emerald-500'
                    }`}
                    style={{ width: `${loadPercent}%` }}
                  />
                </div>
              </div>
            </div>

            <form onSubmit={handleSavePeakLimit} className="flex items-center gap-2 shrink-0">
              <label htmlFor="peak-limit-input" className="text-xs font-medium text-zinc-500 dark:text-zinc-400 flex items-center gap-1">
                <Settings2 className="w-3.5 h-3.5" />
                Peak Limit
              </label>
              <input
                id="peak-limit-input"
                type="number"
                min={1}
                max={500}
                value={limitInput}
                onChange={(e) => setLimitInput(e.target.value)}
                className="w-20 px-2.5 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-sm font-semibold text-zinc-900 dark:text-white focus:outline-none focus:border-brand-400"
              />
              <button
                type="submit"
                disabled={savingLimit}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-semibold hover:opacity-90 transition disabled:opacity-50"
              >
                {savingLimit ? 'Saving...' : 'Apply'}
              </button>
            </form>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="w-12 h-12 rounded-full border-4 border-zinc-200 dark:border-zinc-800 border-t-brand-500 animate-spin" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-20">
            <ChefHat className="w-16 h-16 text-zinc-300 dark:text-zinc-700 mx-auto mb-4" />
            <p className="text-zinc-500 dark:text-zinc-400">No orders in this category.</p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {visibleOrders.map((order) => {
                if (order.status === 'cancelled') return null;
                const cfg = statusConfig[order.status];
                const fifoRank = order.fifo_rank ?? null;
                const isQueuedBeyondPeak =
                  isPeak && order.status === 'received' && fifoRank !== null && fifoRank > peakLimit;
                const isFirstInQueue = isPeak && fifoRank === 1;

                return (
                  <motion.div
                    key={order.id}
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    className={`bg-white dark:bg-zinc-900 rounded-2xl border overflow-hidden shadow-sm ${
                      isFirstInQueue
                        ? 'border-brand-500 ring-2 ring-brand-500/20'
                        : isQueuedBeyondPeak
                          ? 'border-zinc-200 dark:border-zinc-800 opacity-85'
                          : 'border-zinc-200 dark:border-zinc-800'
                    }`}
                  >
                    {/* Card header */}
                    <div className="flex items-center justify-between p-4 border-b border-zinc-200 dark:border-zinc-800 gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {isPeak && fifoRank !== null && (
                          <span
                            className={`px-2 py-0.5 rounded-md text-xs font-bold shrink-0 ${
                              isFirstInQueue
                                ? 'bg-brand-500 text-white'
                                : isQueuedBeyondPeak
                                  ? 'bg-zinc-200 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                                  : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {isFirstInQueue ? 'FIFO #1 · Serve First' : `FIFO #${fifoRank}`}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-sm font-bold text-zinc-900 dark:text-white shrink-0">
                          <Hash className="w-3.5 h-3.5" />
                          Table {order.table_id}
                        </span>
                        {Array.isArray(order.selected_seats) && order.selected_seats.length > 0 && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-xs font-semibold shrink-0">
                            {order.selected_seats.length === 1
                              ? `Seat ${order.selected_seats[0]}`
                              : `Seats ${order.selected_seats.join(', ')}`}
                          </span>
                        )}
                        <span className="text-sm text-zinc-500 dark:text-zinc-400 truncate">{order.customer_name}</span>
                      </div>
                      <span className={`px-2.5 py-1 rounded-full text-xs font-semibold text-white shrink-0 ${cfg.color}`}>
                        {isQueuedBeyondPeak ? 'Queued' : cfg.label}
                      </span>
                    </div>

                    {/* Items */}
                    <div className="p-4 space-y-2">
                      {Object.values(
                        (order.items ?? []).reduce<Record<string, { name: string; quantity: number; price: number }>>((acc, item) => {
                          if (!acc[item.name]) {
                            acc[item.name] = { name: item.name, quantity: 0, price: item.price };
                          }
                          acc[item.name].quantity += item.quantity;
                          return acc;
                        }, {})
                      ).map((item) => (
                        <div key={item.name} className="flex justify-between items-center text-sm">
                          <span className="text-zinc-700 dark:text-zinc-200">
                            <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-brand-500/10 text-brand-500 font-bold text-xs mr-2 tabular-nums">
                              {item.quantity}
                            </span>
                            {item.name}
                          </span>
                          <span className="text-zinc-400 text-xs tabular-nums">{formatCurrency(item.price * item.quantity)}</span>
                        </div>
                      ))}
                      {order.special_instructions && (
                        <div className="flex items-start gap-2 mt-3 p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30">
                          <MessageSquare className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                          <p className="text-xs text-amber-700 dark:text-amber-300">{order.special_instructions}</p>
                        </div>
                      )}
                    </div>

                    {/* Footer */}
                    <div className="flex items-center justify-between p-4 pt-0 gap-2">
                      <span className="flex items-center gap-1 text-xs text-zinc-400">
                        <Clock className="w-3.5 h-3.5" />
                        {timeAgo(order.created_at)}
                      </span>
                      {order.status === 'served' && (
                        order.completed_at ? <span>{ta('order_done')}</span> :
                          <button type="button" onClick={() => void completeOrder(order)}
                            disabled={order.payment_status !== 'paid'}
                            className="rounded-lg bg-brand-600 px-3 py-1.5 text-white disabled:opacity-50">
                            {ta('order_done')}
                          </button>
                      )}
                      {order.status !== 'served' && (
                        isQueuedBeyondPeak ? (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 text-xs font-medium">
                            <Lock className="w-3.5 h-3.5" />
                            Waiting in FIFO (#{fifoRank})
                          </span>
                        ) : (
                          <button
                            onClick={() => advanceStatus(order)}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold transition active:scale-95"
                          >
                            {statusConfig[statusFlow[statusFlow.indexOf(order.status) + 1] as Exclude<OrderStatus, 'cancelled'>].label}
                            <ArrowRight className="w-4 h-4" />
                          </button>
                        )
                      )}
                    </div>
                  </motion.div>
                );
              })}
            </div>

            {filtered.length > visibleLimit && (
              <div className="mt-6 text-center">
                <button
                  onClick={() => setVisibleLimit((v) => v + PAGE_SIZE)}
                  className="px-5 py-2.5 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-sm font-semibold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
                >
                  Show more queued orders ({filtered.length - visibleLimit} remaining)
                </button>
              </div>
            )}
          </>
        )}
        {/* Report Issue / Send Request to Admin */}
        <div className="mt-8 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-brand-500" />
              Report Issue / Send Request to Admin
            </h3>
            <span className={`text-xs font-medium ${requestWords > 100 ? 'text-rose-500' : 'text-zinc-500 dark:text-zinc-400'}`}>
              {requestWords} / 100 words
            </span>
          </div>
          <form onSubmit={handleSubmitChefRequest} className="space-y-3">
            <textarea
              rows={3}
              value={requestText}
              onChange={(e) => {
                const val = e.target.value;
                const words = val.trim() ? val.trim().split(/\s+/) : [];
                if (words.length <= 100) {
                  setRequestText(val);
                } else {
                  setRequestText(words.slice(0, 100).join(' '));
                }
              }}
              placeholder="Describe an issue or request for the Admin (max 100 words)..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-500/30 resize-none"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submittingRequest || !requestText.trim() || requestWords > 100}
                className="px-4 py-2 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold disabled:opacity-50 transition"
              >
                {submittingRequest ? 'Sending...' : 'Send Request'}
              </button>
            </div>
          </form>
          {chefRequests.length > 0 && (
            <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">Recent Requests</p>
              {chefRequests.map((req) => (
                <div key={req.id} className="flex items-start justify-between gap-3 text-xs bg-zinc-50 dark:bg-zinc-800/50 rounded-xl p-3">
                  <p className="text-zinc-700 dark:text-zinc-300">{req.message}</p>
                  <span className={`shrink-0 px-2 py-0.5 rounded-full font-medium capitalize ${
                    req.status === 'resolved'
                      ? 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                      : 'bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                  }`}>
                    {req.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
