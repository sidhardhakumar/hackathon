import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { supabase } from '@/lib/supabase';
import { encryptForAdminIfConfigured } from '@/lib/orders';
import type { Category, MenuItem, Order, RestaurantTable } from '@/lib/types';
import { formatCurrency, timeAgo } from '@/lib/format';
import { useToast } from '@/context/ToastContext';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { LANG_LABELS, type Lang } from '@/lib/i18n';
import AdminFeedbackTab from '@/components/AdminFeedbackTab';
import AdminSecurityTab from '@/components/AdminSecurityTab';
import AdminAiAgentTab from '@/components/AdminAiAgentTab';
import AdminAdvancedAnalytics from '@/components/AdminAdvancedAnalytics';
import AdminGeofenceTab from '@/components/AdminGeofenceTab';
import {
  LayoutDashboard, UtensilsCrossed, ShoppingBag, DollarSign, TrendingUp,
  Plus, Pencil, Trash2, X, Star, Clock, Leaf, Drumstick, Save, Lock,
  ArrowRight, Ban, CheckCircle2, EyeOff, Eye, Users, BarChart3, Calendar,
  Flame, IndianRupee, ShieldCheck, Bot, Globe,
} from 'lucide-react';

type Tab = 'overview' | 'menu' | 'orders' | 'tables' | 'analytics' | 'ai' | 'security' | 'feedback';

/**
 * A single row from the `order_items` table.
 * Different schemas name the item column differently, so every common
 * variant is listed here and resolved in `getLineName` below.
 */
type OrderLine = {
  id?: string;
  name?: string | null;
  item_name?: string | null;
  menu_item_name?: string | null;
  menu_item_id?: string | null;
  quantity: number;
  price: number;
};

const getOrderLines = (order: Order): OrderLine[] =>
  (order as unknown as { order_items?: OrderLine[] | null }).order_items ?? [];

interface SeatBooking {
  id: string;
  table_id: number;
  customer_name: string;
  mobile: string;
  selected_seats: number[];
  payment_status: 'pending' | 'approved' | 'rejected';
  booking_status: 'pending' | 'confirmed' | 'rejected' | 'expired';
  active: boolean;
  checked_in_at: string;
  reviewed_at: string | null;
}

interface TableSeatInfo {
  total_seats: number;
  occupied_seats: number[];
  approved_seats: number[];
  pending_seats: number[];
}

interface DashboardMetrics {
  total_orders: number;
  average_paid_bill: number;
  paid_orders: number;
  pending_orders: number;
  completed_orders: number;
  pending_payments: number;
  total_collections: number;
  today_collections: number;
  monthly_collections: number;
  feedback_count: number;
  complaint_count: number;
  total_items_sold: number;
  popular_items: { count: number; name: string; gradient: string; revenue: number }[];
  peak_hours: { hour: number; count: number; revenue: number }[];
  daily: { day: string; value: number; orders: number }[];
  weekdays: { dow: number; revenue: number; orders: number }[];
}

export default function AdminDashboard() {
  const { notify } = useToast();
  const { isAdmin, loading: authLoading } = useAuth();
  const { adminLang, setAdminLang, ta } = useLanguage();
  const [tab, setTab] = useState<Tab>('overview');
  const [categories, setCategories] = useState<Category[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [seatBookings, setSeatBookings] = useState<SeatBooking[]>([]);
  const [tableSeatMap, setTableSeatMap] = useState<Record<number, TableSeatInfo>>({});
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [dashboardError, setDashboardError] = useState(false);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [showForm, setShowForm] = useState(false);

  useEffect(() => {
    if (authLoading) return;
    if (!isAdmin) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    let active = false;
    let timer: number | undefined;
    let catalogLoaded = false;
    const controller = new AbortController();

    const refresh = async () => {
      if (cancelled || active || document.visibilityState !== 'visible') return;
      active = true;
      try {
        if (!catalogLoaded) {
          const [cats, menu] = await Promise.all([
            supabase.from('categories').select('*').order('sort_order').abortSignal(controller.signal),
            supabase.from('menu_items').select('*').order('created_at', { ascending: false }).abortSignal(controller.signal),
          ]);
          if (cancelled) return;
          if (cats.error || menu.error) throw new Error();
          setCategories((cats.data ?? []) as Category[]);
          setMenuItems((menu.data ?? []) as MenuItem[]);
          catalogLoaded = true;
        }
        const { data, error } = await supabase.rpc('get_admin_dashboard').abortSignal(controller.signal);
        if (cancelled) return;
        if (error || !data) throw new Error();
        setOrders(data.orders as Order[]);
        const loadedTables = data.tables as RestaurantTable[];
        setTables(loadedTables);
        setMetrics(data as DashboardMetrics);
        setDashboardError(false);

        const [bookingsRes, ...seatStatuses] = await Promise.all([
          supabase.rpc('get_admin_seat_bookings'),
          ...loadedTables.map(async (tbl) => {
            const { data: sData } = await supabase.rpc('get_table_seat_status', { p_table_id: tbl.id });
            return { id: tbl.id, status: sData as TableSeatInfo | null };
          }),
        ]);
        if (!cancelled) {
          if (!bookingsRes.error && Array.isArray(bookingsRes.data)) {
            setSeatBookings(bookingsRes.data as SeatBooking[]);
          }
          const nextMap: Record<number, TableSeatInfo> = {};
          for (const item of seatStatuses) {
            if (item.status) nextMap[item.id] = item.status;
          }
          setTableSeatMap(nextMap);
        }
      } catch {
        if (!cancelled) setDashboardError(true);
      } finally {
        active = false;
        if (!cancelled) setLoading(false);
      }
    };

    const scheduleRefresh = () => {
      if (timer !== undefined || document.visibilityState !== 'visible') return;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (active) scheduleRefresh();
        else void refresh();
      }, 750);
    };

    void refresh();
    const interval = window.setInterval(scheduleRefresh, 30000);
    document.addEventListener('visibilitychange', scheduleRefresh);
    const channel = supabase.channel('admin-dashboard')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tables' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'checkins' }, scheduleRefresh)
      .subscribe();

    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(interval);
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', scheduleRefresh);
      void supabase.removeChannel(channel);
    };
  }, [authLoading, isAdmin, reload]);

  // Resolve an item name no matter which column the schema uses.
  const getLineName = (line: OrderLine): string =>
    line.name ??
    line.item_name ??
    line.menu_item_name ??
    menuItems.find((m) => m.id === line.menu_item_id)?.name ??
    'Unknown item';

  const paidOrders = metrics?.paid_orders ?? 0;
  const totalRevenue = metrics?.total_collections ?? 0;
  const totalOrders = metrics?.total_orders ?? 0;
  const avgOrderValue = metrics?.average_paid_bill ?? 0;
  const occupiedTables = tables.filter((table) => table.status !== 'available').length;
  const topDishes = metrics?.popular_items ?? [];
  const popularDishes = topDishes.slice(0, 5);
  const maxDishCount = Math.max(...popularDishes.map((dish) => dish.count), 1);
  const maxTopDishCount = Math.max(...topDishes.map((dish) => dish.count), 1);
  const formatDay = (day: string, options: Intl.DateTimeFormatOptions) =>
    new Date(day + 'T12:00:00Z').toLocaleDateString(adminLang, { ...options, timeZone: 'Asia/Kolkata' });
  const revenueByDay = (metrics?.daily ?? []).slice(-7).map((day) => ({
    value: day.value, label: formatDay(day.day, { weekday: 'short' }),
  }));
  const maxRevenue = Math.max(...revenueByDay.map((day) => day.value), 1);
  const revenue14Days = (metrics?.daily ?? []).map((day) => ({
    value: day.value, orders: day.orders, label: formatDay(day.day, { month: 'short', day: 'numeric' }),
  }));
  const maxRevenue14 = Math.max(...revenue14Days.map((day) => day.value), 1);
  const hourBuckets = (metrics?.peak_hours ?? []).map((hour) => ({
    ...hour, label: `${String(hour.hour).padStart(2, '0')}:00`,
  }));
  const maxHourCount = Math.max(...hourBuckets.map((hour) => hour.count), 1);
  const peakHour = hourBuckets.reduce<(typeof hourBuckets)[number] | null>(
    (max, hour) => max === null || hour.count > max.count ? hour : max, null,
  );
  const dowBuckets = (metrics?.weekdays ?? []).map((day) => ({
    ...day, label: formatDay(`2026-12-${13 + day.dow}`, { weekday: 'short' }),
  }));
  const maxDowRevenue = Math.max(...dowBuckets.map((day) => day.revenue), 1);
  const totalRevenueAll = totalRevenue;
  const totalItemsSold = metrics?.total_items_sold ?? 0;
  const pendingPayments = metrics?.pending_payments ?? 0;

  const deleteMenuItem = async (id: string) => {
    if (!confirm('Are you sure you want to delete this menu item?')) return;

    try {
      const { error } = await supabase.from('menu_items').delete().eq('id', id);
      if (error) throw error;

      setMenuItems((prev) => prev.filter((item) => item.id !== id));
      notify('Menu item deleted successfully.', 'success');
    } catch (error) {
      console.error('Error deleting menu item:', error);
      notify('Failed to delete menu item. Check your admin permissions.', 'error');
    }
  };

  const saveMenuItem = async (item: Partial<MenuItem>) => {
    try {
      if (editingItem) {
        const { data, error } = await supabase
          .from('menu_items')
          .update(item)
          .eq('id', editingItem.id)
          .select()
          .single();

        if (error) throw error;
        if (!data) throw new Error('No menu item was returned by the database.');

        setMenuItems((prev) =>
          prev.map((menuItem) =>
            menuItem.id === editingItem.id ? (data as MenuItem) : menuItem
          )
        );
        notify('Menu item updated successfully.', 'success');
      } else {
        const { data, error } = await supabase
          .from('menu_items')
          .insert(item)
          .select()
          .single();

        if (error) throw error;
        if (!data) throw new Error('No menu item was returned by the database.');

        setMenuItems((prev) => [data as MenuItem, ...prev]);
        notify('Menu item added successfully.', 'success');
      }

      setShowForm(false);
      setEditingItem(null);
    } catch {
      notify('Failed to save menu item. Please check your inputs and admin permissions.', 'error');
    }
  };

  const toggleAvailability = async (item: MenuItem) => {
    try {
      const { error } = await supabase
        .from('menu_items')
        .update({ is_available: !item.is_available })
        .eq('id', item.id);
      if (error) throw error;
      setMenuItems((prev) =>
        prev.map((m) => (m.id === item.id ? { ...m, is_available: !m.is_available } : m))
      );
      notify(`${item.name} is now ${!item.is_available ? 'available' : 'unavailable'}`, 'success');
    } catch {
      notify('Failed to update availability.', 'error');
    }
  };

  const advanceOrder = async (orderId: string) => {
    try {
      const { error } = await supabase.rpc('advance_order_status', { p_order_id: orderId });
      if (error) throw error;
      notify('Order status advanced.', 'success');
    } catch {
      notify('Failed to advance order status.', 'error');
    }
  };

  const cancelOrder = async (orderId: string) => {
    if (!confirm('Cancel this order? This cannot be undone.')) return;
    try {
      const { error } = await supabase.rpc('cancel_order', { p_order_id: orderId });
      if (error) throw error;
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? { ...o, status: 'cancelled' } : o))
      );
      notify('Order cancelled.', 'success');
    } catch {
      notify('Failed to cancel order.', 'error');
    }
  };

  const markPaid = async (order: Order) => {
    try {
      const e2eePayload = await encryptForAdminIfConfigured({
        order_id: order.id,
        invoice_number: order.invoice_number,
        method: 'cash',
        reference: null,
        amount: order.grand_total,
        recorded_at: new Date().toISOString(),
      });
      const { error } = await supabase.rpc('pay_order', {
        p_order_id: order.id,
        p_method: 'cash',
        p_reference: null,
        p_e2ee_payload: e2eePayload,
      });
      if (error) throw error;
      notify('Order marked as paid.', 'success');
    } catch {
      notify('Failed to mark order as paid.', 'error');
    }
  };

  const changeTableStatus = async (tableId: number, status: string) => {
    try {
      const { error } = await supabase.rpc('set_table_status', {
        p_table_id: tableId,
        p_status: status,
      });
      if (status === 'available') {
        try {
          await supabase.rpc('admin_release_table_seats', { p_table_id: tableId });
        } catch {
          // ignore if migration not yet applied
        }
      }
      if (error) {
        notify(`Table ${tableId}: ${error.message}`, 'error');
        return;
      }
      notify(`Table ${tableId} set to ${status.replace('_', ' ')}.`, 'success');
      setReload((r) => r + 1);
    } catch {
      notify('Failed to update table status.', 'error');
    }
  };

  const reviewBookingPayment = async (bookingId: string, decision: 'approved' | 'rejected') => {
    setReviewingId(bookingId);
    try {
      const { error } = await supabase.rpc('admin_review_booking_payment', {
        p_booking_id: bookingId,
        p_decision: decision,
      });
      if (error) {
        notify(`Could not ${decision === 'approved' ? 'approve' : 'reject'} payment.`, 'error');
        return;
      }
      notify(
        decision === 'approved' ? 'Payment approved! Seats confirmed.' : 'Payment rejected and seats released.',
        decision === 'approved' ? 'success' : 'info'
      );
      setReload((r) => r + 1);
    } finally {
      setReviewingId(null);
    }
  };

  if (authLoading || loading) {
    return (
      <div className="pt-20 min-h-screen flex items-center justify-center">
        <div className="w-12 h-12 rounded-full border-4 border-zinc-200 dark:border-zinc-800 border-t-brand-500 animate-spin" />
        </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="pt-20 min-h-screen bg-zinc-50 dark:bg-zinc-950 flex items-center justify-center px-4">
        <div className="text-center max-w-sm">
          <div className="w-20 h-20 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mx-auto mb-6">
            <Lock className="w-10 h-10 text-zinc-300 dark:text-zinc-600" />
            </div>
          <h2 className="font-display text-xl font-bold text-zinc-900 dark:text-white mb-2">Admin Access Required</h2>
          <p className="text-zinc-500 dark:text-zinc-400 mb-6 text-sm">
            The Admin Dashboard is restricted to restaurant administrators. Please sign in with your admin account.
          </p>
          <Link to="/admin/login" className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-brand-500 text-white font-semibold hover:scale-105 transition-all">
            <Lock className="w-4 h-4" /> Admin Login
          </Link>
          </div>
        </div>
    );
  }

  return (
    <div className="pt-20 min-h-screen bg-zinc-50 dark:bg-zinc-950">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <h1 className="font-display text-3xl font-bold text-zinc-900 dark:text-white flex items-center gap-3">
            <span className="inline-flex w-11 h-11 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 items-center justify-center">
              <LayoutDashboard className="w-6 h-6 text-white" />
            </span>
            {ta('admin_dashboard')}
          </h1>
          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 self-start sm:self-auto">
            <Globe className="w-4 h-4 text-brand-500" />
            <select
              aria-label="Admin language"
              value={adminLang}
              onChange={(e) => setAdminLang(e.target.value as Lang)}
              className="bg-transparent text-xs font-medium text-zinc-700 dark:text-zinc-200 focus:outline-none cursor-pointer"
            >
              {(Object.keys(LANG_LABELS) as Lang[]).map((code) => (
                <option key={code} value={code} className="bg-white dark:bg-zinc-900">
                  {LANG_LABELS[code]}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex gap-2 mb-6 overflow-x-auto no-scrollbar">
          {([
            { key: 'overview', label: ta('admin_tab_overview'), icon: TrendingUp },
            { key: 'menu', label: ta('admin_tab_menu'), icon: UtensilsCrossed },
            { key: 'orders', label: ta('admin_tab_orders'), icon: ShoppingBag },
            { key: 'tables', label: ta('admin_tab_tables'), icon: LayoutDashboard },
            { key: 'analytics', label: ta('admin_tab_analytics'), icon: BarChart3 },
            { key: 'feedback', label: ta('feedback_title'), icon: Star },
            { key: 'ai', label: ta('admin_tab_ai'), icon: Bot },
            { key: 'security', label: ta('admin_tab_security'), icon: ShieldCheck },
          ] as const).map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition ${
                tab === t.key
                  ? 'bg-brand-500 text-white'
                  : 'bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800'
              }`}
            >
              <t.icon className="w-4 h-4" />
              {t.label}
            </button>
          ))}
          </div>

        {/* Overview */}
        {dashboardError && (
          <div role="alert" className="mb-4 rounded-lg border border-red-500 p-3">
            {ta('dashboard_refresh_error')}
            <button className="ml-3 underline" type="button" onClick={() => setReload((value) => value + 1)}>
              {ta('dashboard_retry')}
            </button>
          </div>
        )}
        {tab === 'overview' && metrics && (
          <dl className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
            {[
              [ta('dashboard_today'), formatCurrency(metrics.today_collections)],
              [ta('dashboard_month'), formatCurrency(metrics.monthly_collections)],
              [ta('dashboard_pending'), metrics.pending_orders],
              [ta('dashboard_completed'), metrics.completed_orders],
              [ta('dashboard_feedback'), metrics.feedback_count],
              [ta('dashboard_complaints'), metrics.complaint_count],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
                <dt className="text-sm text-zinc-500">{label}</dt><dd className="font-bold">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {tab === 'overview' && metrics && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
            {/* Stat cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                { label: 'Total Revenue', value: formatCurrency(totalRevenue), icon: DollarSign, color: 'from-emerald-400 to-emerald-600' },
                { label: 'Total Orders', value: totalOrders.toString(), icon: ShoppingBag, color: 'from-sky-400 to-sky-600' },
                { label: 'Avg Order Value', value: formatCurrency(avgOrderValue), icon: TrendingUp, color: 'from-brand-400 to-brand-600' },
                { label: 'Paid Orders', value: paidOrders.toString(), icon: Star, color: 'from-amber-400 to-amber-600' },
              ].map((s, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: i * 0.05 }}
                  className="bg-white dark:bg-zinc-900 rounded-2xl p-5 border border-zinc-200 dark:border-zinc-800"
                >
                  <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${s.color} flex items-center justify-center mb-3`}>
                    <s.icon className="w-5 h-5 text-white" />
                    </div>
                  <p className="text-2xl font-bold text-zinc-900 dark:text-white">{s.value}</p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">{s.label}</p>
                </motion.div>
              ))}
              </div>

            {/* Revenue chart */}
            <div className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800">
              <h3 className="font-semibold text-zinc-900 dark:text-white mb-4">Revenue (Last 7 Days)</h3>
              <div className="flex items-end justify-between gap-3 h-48">
                {revenueByDay.map((d, i) => (
                  <div key={i} className="flex-1 flex flex-col items-center gap-2">
                    <span className="text-xs text-zinc-500 dark:text-zinc-400 font-medium">
                      {d.value > 0 ? formatCurrency(d.value) : ''}
                    </span>
                    <motion.div
                      initial={{ height: 0 }}
                      animate={{ height: `${(d.value / maxRevenue) * 100}%` }}
                      transition={{ delay: i * 0.05, type: 'spring', stiffness: 100 }}
                      className="w-full bg-gradient-to-t from-brand-500 to-brand-400 rounded-t-lg min-h-[4px]"
                    />
                    <span className="text-xs text-zinc-400">{d.label}</span>
                    </div>
                ))}
                </div>
              </div>

            {/* Popular dishes + table occupancy */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800">
                <h3 className="font-semibold text-zinc-900 dark:text-white mb-4">Popular Dishes</h3>
                <div className="space-y-3">
                  {popularDishes.length === 0 ? (
                    <p className="text-sm text-zinc-400">No order data yet.</p>
                  ) : popularDishes.map((d, i) => (
                    <div key={d.name} className="flex items-center gap-3">
                      <span className="text-sm font-bold text-zinc-400 w-5">#{i + 1}</span>
                      <div className={`w-8 h-8 rounded-lg bg-gradient-to-br ${d.gradient} shrink-0`} />
                      <span className="flex-1 text-sm font-medium text-zinc-900 dark:text-white">{d.name}</span>
                      <div className="flex-1 max-w-[100px]">
                        <div className="h-2 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                          <motion.div
                            initial={{ width: 0 }}
                            animate={{ width: `${(d.count / maxDishCount) * 100}%` }}
                            className="h-full bg-brand-500 rounded-full"
                          />
                          </div>
                        </div>
                      <span className="text-xs text-zinc-400 w-8 text-right">{d.count}</span>
                      </div>
                  ))}
                  </div>
                </div>

              <div className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800">
                <h3 className="font-semibold text-zinc-900 dark:text-white mb-4">Table Occupancy</h3>
                <div className="grid grid-cols-5 gap-2">
                  {tables.map((t) => {
                    const colors: Record<string, string> = {
                      available: 'bg-emerald-500', occupied: 'bg-rose-500',
                      waiting_bill: 'bg-amber-500', reserved: 'bg-sky-500',
                    };
                    return (
                      <div key={t.id} className="aspect-square rounded-lg bg-zinc-100 dark:bg-zinc-800 flex flex-col items-center justify-center gap-1">
                        <div className={`w-3 h-3 rounded-full ${colors[t.status] || 'bg-zinc-400'}`} />
                        <span className="text-xs font-bold text-zinc-600 dark:text-zinc-300">T{t.id}</span>
                        </div>
                    );
                  })}
                  </div>
                <div className="mt-4 flex flex-wrap gap-3 text-xs">
                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> Available ({tables.filter((t) => t.status === 'available').length})</span>
                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> Occupied ({occupiedTables})</span>
                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-amber-500" /> Bill ({tables.filter((t) => t.status === 'waiting_bill').length})</span>
                  </div>
                </div>
              </div>
          </motion.div>
        )}

        {/* Menu management */}
        {tab === 'menu' && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <div className="flex justify-between items-center mb-4">
              <p className="text-sm text-zinc-500 dark:text-zinc-400">{menuItems.length} menu items</p>
              <button
                onClick={() => { setEditingItem(null); setShowForm(true); }}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-brand-500 text-white text-sm font-semibold hover:scale-105 transition"
              >
                <Plus className="w-4 h-4" /> Add Item
              </button>
              </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {menuItems.map((item) => {
                const cat = categories.find((c) => c.id === item.category_id);
                return (
                  <div key={item.id} className="bg-white dark:bg-zinc-900 rounded-xl p-4 border border-zinc-200 dark:border-zinc-800">
                    <div className="flex items-start justify-between mb-2">
                      <div className="flex items-center gap-2">
                        <div className={`w-10 h-10 rounded-lg bg-gradient-to-br ${item.gradient} shrink-0`} />
                        <div>
                          <p className="font-semibold text-zinc-900 dark:text-white text-sm">{item.name}</p>
                          <p className="text-xs text-zinc-400">{cat?.name}</p>
                          </div>
                        </div>
                      <div className="flex gap-1">
                        <button
                          onClick={() => toggleAvailability(item)}
                          title={item.is_available ? 'Make unavailable' : 'Make available'}
                          className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
                        >
                          {item.is_available
                            ? <Eye className="w-4 h-4 text-emerald-400" />
                            : <EyeOff className="w-4 h-4 text-zinc-400" />}
                        </button>
                        <button onClick={() => { setEditingItem(item); setShowForm(true); }} className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 transition">
                          <Pencil className="w-4 h-4 text-zinc-400" />
                        </button>
                        <button onClick={() => deleteMenuItem(item.id)} className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 transition">
                          <Trash2 className="w-4 h-4 text-rose-400" />
                        </button>
                        </div>
                      </div>
                    <div className="flex items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
                      <span className="font-bold text-brand-500 text-sm">{formatCurrency(item.price)}</span>
                      <span className="flex items-center gap-0.5"><Star className="w-3 h-3 text-amber-400 fill-amber-400" />{item.rating}</span>
                      <span className="flex items-center gap-0.5"><Clock className="w-3 h-3" />{item.prep_time}m</span>
                      {item.is_veg ? <Leaf className="w-3 h-3 text-emerald-500" /> : <Drumstick className="w-3 h-3 text-rose-500" />}
                      </div>
                    </div>
                );
              })}
              </div>
          </motion.div>
        )}

        {/* Orders */}
        {tab === 'orders' && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            {orders.length === 0 ? (
              <p className="text-center text-zinc-500 py-20">No orders yet.</p>
            ) : (
              <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 overflow-hidden overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-zinc-50 dark:bg-zinc-950/50 text-left text-xs text-zinc-500 uppercase">
                    <tr>
                      <th className="px-4 py-3 font-medium">Invoice</th>
                      <th className="px-4 py-3 font-medium">Table</th>
                      <th className="px-4 py-3 font-medium">Customer</th>
                      <th className="px-4 py-3 font-medium">Items</th>
                      <th className="px-4 py-3 font-medium">Total</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Payment</th>
                      <th className="px-4 py-3 font-medium">Time</th>
                      <th className="px-4 py-3 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map((o) => {
                      const lines = getOrderLines(o);
                      const booking = seatBookings.find(
                        (b) => b.table_id === o.table_id && b.customer_name.toLowerCase() === o.customer_name.toLowerCase()
                      );
                      const seatText = booking?.selected_seats?.length
                        ? booking.selected_seats.map((s) => `S${s}`).join(', ')
                        : null;
                      return (
                        <tr key={o.id} className="border-t border-zinc-100 dark:border-zinc-800/50 align-top">
                          <td className="px-4 py-3 font-mono text-xs text-zinc-600 dark:text-zinc-300">{o.invoice_number}</td>
                          <td className="px-4 py-3 font-medium text-zinc-900 dark:text-white">
                            <div>T{o.table_id}</div>
                            {seatText && <div className="text-xs text-zinc-500 dark:text-zinc-400">{seatText}</div>}
                          </td>
                          <td className="px-4 py-3 text-zinc-600 dark:text-zinc-300">{o.customer_name}</td>
                          <td className="px-4 py-3 text-zinc-500 min-w-[220px]">
                            {lines.length === 0 ? (
                              <span className="text-xs text-zinc-400">{o.item_count} item(s)</span>
                            ) : (
                              <ul className="space-y-0.5">
                                {lines.map((line, idx) => (
                                  <li key={line.id ?? idx} className="text-xs text-zinc-700 dark:text-zinc-300">
                                    <span className="font-semibold">{line.quantity}×</span> {getLineName(line)}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </td>
                          <td className="px-4 py-3 font-bold text-zinc-900 dark:text-white">{formatCurrency(Number(o.grand_total))}</td>
                          <td className="px-4 py-3">
                            <span className="px-2 py-0.5 rounded-full text-xs font-medium capitalize bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
                              {o.status}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                              o.payment_status === 'paid'
                                ? 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400'
                                : 'bg-amber-100 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400'
                            }`}>
                              {o.payment_status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs text-zinc-400">{timeAgo(o.created_at)}</td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1">
                              {o.status !== 'served' && o.status !== 'cancelled' && (
                                <button
                                  onClick={() => advanceOrder(o.id)}
                                  title="Advance status"
                                  className="p-1.5 rounded-lg bg-brand-500/10 text-brand-500 hover:bg-brand-500/20 transition"
                                >
                                  <ArrowRight className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {o.payment_status !== 'paid' && o.status !== 'cancelled' && (
                                <button
                                  onClick={() => markPaid(o)}
                                  title="Mark as paid"
                                  className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/20 transition"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {o.status !== 'served' && o.status !== 'cancelled' && (
                                <button
                                  onClick={() => cancelOrder(o.id)}
                                  title="Cancel order"
                                  className="p-1.5 rounded-lg bg-rose-500/10 text-rose-500 hover:bg-rose-500/20 transition"
                                >
                                  <Ban className="w-3.5 h-3.5" />
                                </button>
                              )}
                              </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
            )}
          </motion.div>
        )}

        {/* Tables & Seat Bookings */}
        {tab === 'tables' && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
            <AdminGeofenceTab />
            <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-500 dark:text-zinc-400">
              <span className="flex items-center gap-1.5">🟢 Payment approved</span>
              <span className="flex items-center gap-1.5">🟡 Pending verification</span>
              <span className="flex items-center gap-1.5">🔴 Payment rejected</span>
              <span className="flex items-center gap-1.5">⚪ Available seat</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {tables.map((t) => {
                const seatInfo = tableSeatMap[t.id];
                const totalSeats = seatInfo?.total_seats ?? t.seats ?? 4;
                const approvedSeats = seatInfo?.approved_seats ?? [];
                const pendingSeats = seatInfo?.pending_seats ?? [];
                const occupiedCount = new Set([...approvedSeats, ...pendingSeats]).size;
                const freeCount = Math.max(0, totalSeats - occupiedCount);
                const availabilityLabel =
                  freeCount === 0
                    ? 'Fully Reserved'
                    : freeCount < totalSeats
                      ? 'Partially Available'
                      : 'Available';
                const statusLabels: Record<string, string> = {
                  available: 'Available', occupied: 'Occupied',
                  waiting_bill: 'Waiting Bill', reserved: 'Reserved',
                };
                return (
                  <div key={t.id} className="bg-white dark:bg-zinc-900 rounded-xl p-4 border border-zinc-200 dark:border-zinc-800">
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-xl font-bold text-zinc-900 dark:text-white">T{t.id}</p>
                      <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                        freeCount === 0
                          ? 'bg-zinc-200 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400'
                          : freeCount < totalSeats
                            ? 'bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                            : 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                      }`}>
                        {availabilityLabel}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-3">
                      {freeCount}/{totalSeats} seats free
                    </p>
                    <div className="grid grid-cols-4 gap-1.5 mb-3">
                      {Array.from({ length: totalSeats }, (_, idx) => idx + 1).map((seatNum) => {
                        const isApproved = approvedSeats.includes(seatNum);
                        const isPending = pendingSeats.includes(seatNum);
                        const icon = isApproved ? '🟢' : isPending ? '🟡' : '⚪';
                        return (
                          <div
                            key={seatNum}
                            title={`Seat ${seatNum}: ${isApproved ? 'Approved' : isPending ? 'Pending' : 'Available'}`}
                            className="flex flex-col items-center justify-center py-1.5 rounded-lg bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200 dark:border-zinc-700 text-[11px]"
                          >
                            <span>{icon}</span>
                            <span className="text-zinc-600 dark:text-zinc-300 font-medium">S{seatNum}</span>
                          </div>
                        );
                      })}
                    </div>
                    <select
                      value={t.status}
                      onChange={(e) => changeTableStatus(t.id, e.target.value)}
                      className="w-full text-xs rounded-lg bg-zinc-100 dark:bg-zinc-800 border-0 text-zinc-600 dark:text-zinc-300 px-2 py-1.5 focus:outline-none cursor-pointer"
                    >
                      {Object.keys(statusLabels).map((s) => (
                        <option key={s} value={s}>{statusLabels[s]}</option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>

            {/* Seat Bookings & Payment Approvals */}
            <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
                <h3 className="font-semibold text-zinc-900 dark:text-white">
                  Seat Bookings &amp; Payment Approvals ({seatBookings.length})
                </h3>
              </div>
              {seatBookings.length === 0 ? (
                <p className="text-center text-zinc-500 py-10 text-sm">No seat bookings yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-zinc-50 dark:bg-zinc-800/50 text-zinc-500 text-xs uppercase">
                      <tr>
                        <th className="text-left px-4 py-3">Booking ID</th>
                        <th className="text-left px-4 py-3">Table</th>
                        <th className="text-left px-4 py-3">Seats</th>
                        <th className="text-left px-4 py-3">Customer</th>
                        <th className="text-left px-4 py-3">Payment</th>
                        <th className="text-right px-4 py-3">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                      {seatBookings.map((b) => (
                        <tr key={b.id} className="hover:bg-zinc-50/50 dark:hover:bg-zinc-800/30">
                          <td className="px-4 py-3 font-mono text-xs text-zinc-500">{b.id.slice(0, 8)}…</td>
                          <td className="px-4 py-3 font-semibold text-zinc-900 dark:text-white">T{b.table_id}</td>
                          <td className="px-4 py-3 text-xs text-zinc-700 dark:text-zinc-300">
                            {(b.selected_seats ?? []).map((s) => `S${s}`).join(', ')}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-medium text-zinc-900 dark:text-white">{b.customer_name}</div>
                            <div className="text-xs text-zinc-500">{b.mobile}</div>
                          </td>
                          <td className="px-4 py-3">
                            <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium ${
                              b.payment_status === 'approved'
                                ? 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                                : b.payment_status === 'rejected'
                                  ? 'bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                                  : 'bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                            }`}>
                              {b.payment_status === 'approved' ? '🟢 Approved' : b.payment_status === 'rejected' ? '🔴 Rejected' : '🟡 Pending'}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            {b.payment_status === 'pending' ? (
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={reviewingId === b.id}
                                  onClick={() => reviewBookingPayment(b.id, 'approved')}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium disabled:opacity-50"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={reviewingId === b.id}
                                  onClick={() => reviewBookingPayment(b.id, 'rejected')}
                                  className="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-xs font-medium disabled:opacity-50"
                                >
                                  Reject
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-zinc-400 capitalize">{b.booking_status}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </motion.div>
        )}
        {/* Analytics */}
        {tab === 'analytics' && metrics && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
            <AdminAdvancedAnalytics />
            {orders.length === 0 ? (
              <div className="text-center py-20">
                <BarChart3 className="w-16 h-16 text-zinc-300 dark:text-zinc-700 mx-auto mb-4" />
                <p className="text-zinc-500 dark:text-zinc-400">No order data to analyze yet.</p>
                </div>
            ) : (
              <>
                {/* Summary stat cards */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  {[
                    { label: 'Total Revenue', value: formatCurrency(totalRevenueAll), icon: IndianRupee, color: 'from-emerald-400 to-emerald-600' },
                    { label: 'Items Sold', value: totalItemsSold.toString(), icon: Flame, color: 'from-orange-400 to-orange-600' },
                    { label: 'Pending Payments', value: pendingPayments.toString(), icon: ShoppingBag, color: 'from-amber-400 to-amber-600' },
                    { label: 'Peak Hour', value: peakHour ? peakHour.label : '—', icon: Clock, color: 'from-sky-400 to-sky-600' },
                  ].map((s, i) => (
                    <motion.div
                      key={i}
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: i * 0.05 }}
                      className="bg-white dark:bg-zinc-900 rounded-2xl p-5 border border-zinc-200 dark:border-zinc-800"
                    >
                      <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${s.color} flex items-center justify-center mb-3`}>
                        <s.icon className="w-5 h-5 text-white" />
                        </div>
                      <p className="text-2xl font-bold text-zinc-900 dark:text-white">{s.value}</p>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">{s.label}</p>
                    </motion.div>
                  ))}
                  </div>

                {/* Revenue trend — 14 days */}
                <div className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800">
                  <div className="flex items-center gap-2 mb-4">
                    <TrendingUp className="w-5 h-5 text-brand-500" />
                    <h3 className="font-semibold text-zinc-900 dark:text-white">Revenue Trend (14 Days)</h3>
                    </div>
                  <div className="flex items-end justify-between gap-1.5 h-48">
                    {revenue14Days.map((d, i) => (
                      <div key={i} className="flex-1 flex flex-col items-center gap-1.5 group relative">
                        <div className="absolute -top-8 opacity-0 group-hover:opacity-100 transition pointer-events-none whitespace-nowrap text-xs bg-zinc-900 text-white px-2 py-1 rounded-lg z-10">
                          {formatCurrency(d.value)} · {d.orders} orders
                          </div>
                        <motion.div
                          initial={{ height: 0 }}
                          animate={{ height: `${(d.value / maxRevenue14) * 100}%` }}
                          transition={{ delay: i * 0.03, type: 'spring', stiffness: 100 }}
                          className="w-full bg-gradient-to-t from-brand-600 to-brand-400 rounded-t-lg min-h-[3px] hover:from-brand-500 hover:to-brand-300 transition-colors"
                        />
                        <span className="text-[10px] text-zinc-400 hidden sm:block">{d.label}</span>
                        </div>
                    ))}
                    </div>
                  </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {/* Popular menu items — top 10 */}
                  <div className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800">
                    <div className="flex items-center gap-2 mb-4">
                      <Flame className="w-5 h-5 text-orange-500" />
                      <h3 className="font-semibold text-zinc-900 dark:text-white">Popular Menu Items</h3>
                      </div>
                    {topDishes.length === 0 ? (
                      <p className="text-sm text-zinc-400">No dish data yet.</p>
                    ) : (
                      <div className="space-y-2.5">
                        {topDishes.map((d, i) => (
                          <div key={d.name} className="flex items-center gap-3">
                            <span className="text-xs font-bold text-zinc-400 w-6 shrink-0">#{i + 1}</span>
                            <div className={`w-7 h-7 rounded-lg bg-gradient-to-br ${d.gradient} shrink-0`} />
                            <span className="flex-1 text-sm font-medium text-zinc-900 dark:text-white truncate">{d.name}</span>
                            <div className="flex-1 max-w-[80px]">
                              <div className="h-2 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                                <motion.div
                                  initial={{ width: 0 }}
                                  animate={{ width: `${(d.count / maxTopDishCount) * 100}%` }}
                                  transition={{ delay: i * 0.05 }}
                                  className="h-full bg-gradient-to-r from-orange-400 to-orange-500 rounded-full"
                                />
                                </div>
                              </div>
                            <span className="text-xs text-zinc-500 dark:text-zinc-400 w-8 text-right">{d.count}</span>
                            <span className="text-xs text-emerald-500 font-medium w-16 text-right">{formatCurrency(d.revenue)}</span>
                            </div>
                        ))}
                        </div>
                    )}
                    </div>

                  {/* Revenue by day of week */}
                  <div className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800">
                    <div className="flex items-center gap-2 mb-4">
                      <Calendar className="w-5 h-5 text-sky-500" />
                      <h3 className="font-semibold text-zinc-900 dark:text-white">Revenue by Day of Week</h3>
                      </div>
                    <div className="flex items-end justify-between gap-3 h-48">
                      {dowBuckets.map((d, i) => (
                        <div key={i} className="flex-1 flex flex-col items-center gap-2">
                          <span className="text-[10px] text-zinc-500 dark:text-zinc-400 font-medium">
                            {d.revenue > 0 ? formatCurrency(d.revenue) : ''}
                          </span>
                          <motion.div
                            initial={{ height: 0 }}
                            animate={{ height: `${(d.revenue / maxDowRevenue) * 100}%` }}
                            transition={{ delay: i * 0.05, type: 'spring', stiffness: 100 }}
                            className="w-full bg-gradient-to-t from-sky-600 to-sky-400 rounded-t-lg min-h-[4px]"
                          />
                          <span className="text-xs text-zinc-400">{d.label}</span>
                          </div>
                      ))}
                      </div>
                    </div>
                  </div>

                {/* Peak ordering times — hourly heatmap */}
                <div className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800">
                  <div className="flex items-center gap-2 mb-4">
                    <Clock className="w-5 h-5 text-brand-500" />
                    <h3 className="font-semibold text-zinc-900 dark:text-white">Peak Ordering Times</h3>
                    </div>
                  {hourBuckets.length === 0 ? (
                    <p className="text-sm text-zinc-400">No hourly data yet.</p>
                  ) : (
                    <>
                      <div className="flex items-end justify-between gap-1.5 h-40">
                        {hourBuckets.map((b, i) => (
                          <div key={i} className="flex-1 flex flex-col items-center gap-1.5 group relative">
                            <div className="absolute -top-8 opacity-0 group-hover:opacity-100 transition pointer-events-none whitespace-nowrap text-xs bg-zinc-900 text-white px-2 py-1 rounded-lg z-10">
                              {b.count} orders · {formatCurrency(b.revenue)}
                              </div>
                            <motion.div
                              initial={{ height: 0 }}
                              animate={{ height: `${(b.count / maxHourCount) * 100}%` }}
                              transition={{ delay: i * 0.04, type: 'spring', stiffness: 100 }}
                              className="w-full rounded-t-lg min-h-[4px] bg-gradient-to-t from-brand-600 to-brand-400 group-hover:from-brand-500 group-hover:to-brand-300 transition-colors"
                            />
                            <span className="text-[10px] text-zinc-400">{b.label}</span>
                            </div>
                        ))}
                        </div>
                      <div className="mt-4 flex items-center justify-between text-xs text-zinc-400">
                        <span>Quietest: {hourBuckets[0]?.label ?? '—'}</span>
                        <div className="flex items-center gap-2">
                          <span>Less</span>
                          <div className="flex gap-0.5">
                            {[0.2, 0.4, 0.6, 0.8, 1].map((o) => (
                              <div
                                key={o}
                                className="w-4 h-3 rounded-sm bg-brand-500"
                                style={{ opacity: o }}
                              />
                            ))}
                            </div>
                          <span>More</span>
                          </div>
                        <span>Busiest: {peakHour?.label ?? '—'}</span>
                        </div>
                    </>
                  )}
                  </div>
              </>
            )}
          </motion.div>
        )}

        {/* AI Agent */}
        {tab === 'feedback' && <AdminFeedbackTab />}
        {tab === 'ai' && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <AdminAiAgentTab />
          </motion.div>
        )}

        {/* Security & Vault */}
        {tab === 'security' && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <AdminSecurityTab />
          </motion.div>
        )}

      </div>

      {/* Menu item form modal */}
      <AnimatePresence>
        {showForm && (
          <MenuItemForm
            item={editingItem}
            categories={categories}
            onSave={saveMenuItem}
            onClose={() => { setShowForm(false); setEditingItem(null); }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function MenuItemForm({
  item, categories, onSave, onClose,
}: {
  item: MenuItem | null;
  categories: Category[];
  onSave: (item: Partial<MenuItem>) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(item?.name || '');
  const [description, setDescription] = useState(item?.description || '');
  const [price, setPrice] = useState(item?.price.toString() || '');
  const [categoryId, setCategoryId] = useState(item?.category_id || categories[0]?.id || '');
  const [isVeg, setIsVeg] = useState(item?.is_veg ?? true);
  const [rating, setRating] = useState(item?.rating.toString() || '4.5');
  const [prepTime, setPrepTime] = useState(item?.prep_time.toString() || '15');
  const [gradient, setGradient] = useState(item?.gradient || 'from-amber-400 to-orange-500');
  const [formError, setFormError] = useState('');

  const gradients = [
    'from-amber-400 to-orange-500', 'from-orange-400 to-red-500',
    'from-green-400 to-emerald-600', 'from-red-500 to-rose-700',
    'from-yellow-400 to-amber-600', 'from-slate-300 to-gray-500',
  ];

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError('');

    const parsedPrice = Number(price);
    const parsedRating = Number(rating);
    const parsedPrepTime = Number(prepTime);

    if (!name.trim()) {
      setFormError('Please enter the menu item name.');
      return;
    }
    if (!price.trim() || !Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      setFormError('Please enter a valid price greater than zero.');
      return;
    }
    if (!categoryId) {
      setFormError('Please select a category.');
      return;
    }

    onSave({
      name: name.trim(),
      description: description.trim(),
      price: parsedPrice,
      category_id: categoryId,
      is_veg: isVeg,
      rating: Number.isFinite(parsedRating)
        ? Math.min(5, Math.max(0, parsedRating))
        : 4.5,
      prep_time:
        Number.isInteger(parsedPrepTime) && parsedPrepTime > 0
          ? parsedPrepTime
          : 15,
      gradient,
      is_available: item ? item.is_available : true,
    });
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
      className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <motion.div
        initial={{ scale: 0.9, y: 20 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.9, y: 20 }}
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-zinc-900 rounded-3xl p-6 max-w-lg w-full max-h-[90vh] overflow-y-auto"
      >
        <div className="flex justify-between items-center mb-4">
          <h3 className="font-display text-xl font-bold text-zinc-900 dark:text-white">
            {item ? 'Edit Menu Item' : 'Add Menu Item'}
          </h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 transition">
            <X className="w-5 h-5 text-zinc-400" />
          </button>
          </div>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1 block">Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} required
              className="w-full px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none text-sm text-zinc-900 dark:text-white" />
            </div>
          <div>
            <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1 block">Description</label>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2}
              className="w-full px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none text-sm text-zinc-900 dark:text-white resize-none" />
            </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1 block">Price (₹)</label>
              <input type="number" value={price} onChange={(e) => setPrice(e.target.value)} required
                className="w-full px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none text-sm text-zinc-900 dark:text-white" />
              </div>
            <div>
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1 block">Category</label>
              <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none text-sm text-zinc-900 dark:text-white">
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              </div>
            </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1 block">Rating</label>
              <input type="number" step="0.1" value={rating} onChange={(e) => setRating(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none text-sm text-zinc-900 dark:text-white" />
              </div>
            <div>
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1 block">Prep (min)</label>
              <input type="number" value={prepTime} onChange={(e) => setPrepTime(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none text-sm text-zinc-900 dark:text-white" />
              </div>
            <div>
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1 block">Veg</label>
              <button type="button" onClick={() => setIsVeg(!isVeg)}
                className={`w-full px-3 py-2 rounded-lg text-sm font-medium transition ${
                  isVeg ? 'bg-emerald-500 text-white' : 'bg-rose-500 text-white'
                }`}>
                {isVeg ? 'Veg' : 'Non-Veg'}
              </button>
              </div>
            </div>
          <div>
            <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1 block">Color Theme</label>
            <div className="flex gap-2 flex-wrap">
              {gradients.map((g) => (
                <button key={g} type="button" onClick={() => setGradient(g)}
                  className={`w-10 h-10 rounded-lg bg-gradient-to-br ${g} ${gradient === g ? 'ring-2 ring-offset-2 ring-brand-500' : ''}`} />
              ))}
              </div>
            </div>
          {formError && (
            <p className="text-sm text-rose-500 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 rounded-lg">{formError}</p>
          )}
          <button type="submit"
            className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-brand-500 text-white font-semibold hover:scale-[1.02] transition">
            <Save className="w-5 h-5" /> {item ? 'Update' : 'Add'} Item
          </button>
        </form>
      </motion.div>
    </motion.div>
  );
}
