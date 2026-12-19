import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Star } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { encryptForAdminIfConfigured, fetchOrderDetails, getBillRealtimeTopic } from '@/lib/orders';
import { liveCheckout, openCheckout } from '@/lib/razorpay';
import { getOrderAccessToken } from '@/lib/crypto';
import type { Order, OrderItem } from '@/lib/types';
import { formatCurrency } from '@/lib/format';
import { useToast } from '@/context/ToastContext';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import {
  Receipt, Download, Printer, CheckCircle2,
  ArrowRight, UtensilsCrossed,
} from 'lucide-react';

export default function Bill() {
  const { orderId } = useParams<{ orderId: string }>();
  const { notify } = useToast();
  const { isStaff } = useAuth();
  const { t } = useLanguage();
  const [order, setOrder] = useState<Order | null>(null);
  const [items, setItems] = useState<OrderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [paymentReference, setPaymentReference] = useState<string>('');
  const [paying, setPaying] = useState(false);
  const [paid, setPaid] = useState(false);
  const [itemRatings, setItemRatings] = useState<Record<string, number>>({});
  const [itemComments, setItemComments] = useState<Record<string, string>>({});
  const [submittedReviews, setSubmittedReviews] = useState<Record<string, boolean>>({});
  const [submittingReviewId, setSubmittingReviewId] = useState<string | null>(null);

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
      const token = getOrderAccessToken(orderId);
      try {
        const details = await fetchOrderDetails(orderId, token);
        if (!mounted) return;
        if (details) {
          setOrder(details.order);
          const isNowPaid = details.order.payment_status === 'paid';
          setPaid(isNowPaid);
          if (isNowPaid) {
            localStorage.removeItem('lastOrderId');
          }
          setItems(details.items);
        }
      } finally {
        refreshing = false;
        if (mounted) setLoading(false);
      }
    };

    void refresh();

    const poll = window.setInterval(() => { void refresh(); }, 4000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);

    const token = getOrderAccessToken(orderId);
    let customerChannel: ReturnType<typeof supabase.channel> | null = null;
    const staffChannel = isStaff
      ? supabase.channel(`staff-bill-${orderId}`).on('postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'orders', filter: `id=eq.${orderId}` },
        () => { void refresh(); },
      ).subscribe()
      : null;
    if (token && !isStaff) {
      void getBillRealtimeTopic(token).then((topic) => {
        if (!topic || !mounted) return;
        customerChannel = supabase.channel(topic)
          .on('broadcast', { event: 'bill_changed' }, () => { void refresh(); })
          .subscribe();
      }).catch(() => {});
    }

    return () => {
      mounted = false;
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      if (staffChannel) void supabase.removeChannel(staffChannel);
      if (customerChannel) void supabase.removeChannel(customerChannel);
    };
  }, [orderId, isStaff]);

  // Payment is confirmed by staff only (the database enforces this too).
  const handlePay = async () => {
    if (!order || !isStaff || paying) return;
    setPaying(true);

    const trimmedRef = paymentReference.trim() || null;
    const e2eePayload = await encryptForAdminIfConfigured({
      order_id: order.id,
      invoice_number: order.invoice_number,
      method: 'cash',
      reference: trimmedRef,
      amount: order.grand_total,
      recorded_at: new Date().toISOString(),
    });

    const { error } = await supabase.rpc('pay_order', {
      p_order_id: order.id,
      p_method: 'cash',
      p_reference: trimmedRef,
      p_e2ee_payload: e2eePayload,
    });

    if (error) {
      notify('Could not record the payment. Please try again.', 'error');
      setPaying(false);
      return;
    }

    setPaying(false);
    setPaid(true);
    setOrder({ ...order, payment_status: 'paid', payment_method: 'cash' });
    notify(t('bill_cash_recorded'), 'success');
  };

  const handleSubmitItemReview = async (item: OrderItem) => {
    if (!order || order.payment_status !== 'paid') return;
    const rating = itemRatings[item.id] ?? 0;
    if (rating < 1 || rating > 5) {
      notify('Please select a star rating (1–5) before submitting.', 'info');
      return;
    }
    setSubmittingReviewId(item.id);
    try {
      const paymentId = order.razorpay_payment_id || order.id;
      const { error } = await supabase.from('customer_feedback').insert({
        order_id: order.id,
        rating,
        comment: `[${item.item_name}] ${itemComments[item.id]?.trim() || 'Rated after payment'} (payment: ${paymentId})`,
        customer_name: order.customer_name || 'Guest',
      });
      if (error) {
        console.error('Review insert error:', { code: error.code, message: error.message });
        notify('Could not submit review right now.', 'error');
        return;
      }
      setSubmittedReviews((prev) => ({ ...prev, [item.id]: true }));
      notify(`Thank you for rating ${item.item_name}!`, 'success');
    } finally {
      setSubmittingReviewId(null);
    }
  };

  const handlePrint = () => window.print();
  const handleDownload = () => {
    if (!order) return;
    const content = [
      'Unitech Restaurant - South Indian Kitchen',
      '===============================',
      `Invoice: ${order.invoice_number}`,
      `Date: ${new Date(order.created_at).toLocaleString()}`,
      `Customer: ${order.customer_name}`,
      `Table: ${order.table_id}`,
      '',
      'Items:',
      ...items.map((i) => `  ${i.name} x${i.quantity} = ${formatCurrency(i.price * i.quantity)}`),
      '',
      `Subtotal: ${formatCurrency(order.subtotal)}`,
      `GST (5%): ${formatCurrency(order.gst)}`,
      `Grand Total: ${formatCurrency(order.grand_total)}`,
      `Payment: ${order.payment_method || 'N/A'}`,
      '',
      'Thank you for dining with us!',
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${order.invoice_number}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="pt-20 min-h-screen flex items-center justify-center">
        <div className="w-12 h-12 rounded-full border-4 border-zinc-200 dark:border-zinc-800 border-t-brand-500 animate-spin" />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="pt-20 min-h-screen flex items-center justify-center text-center">
        <div>
          <p className="text-zinc-500 mb-4">Bill not found.</p>
          <Link to="/menu" className="text-brand-500 underline">Back to menu</Link>
        </div>
      </div>
    );
  }

  if (order.status !== 'served' && order.status !== 'done') {
    return (
      <div className="pt-20 min-h-screen flex items-center justify-center text-center px-4">
        <div className="max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 space-y-4">
          <p className="text-zinc-700 dark:text-zinc-200 font-medium" role="status">
            Your bill will be available once your order is served.
          </p>
          <Link
            to={`/track/${order.id}`}
            className="inline-block rounded-xl bg-brand-600 hover:bg-brand-700 px-5 py-2.5 text-sm font-semibold text-white transition"
          >
            Track Order
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="pt-20 min-h-screen">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Invoice card */}
        <motion.div
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-white dark:bg-zinc-900 rounded-3xl border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden print:shadow-none print:border-0"
        >
          {/* Header */}
          <div className="bg-gradient-to-br from-brand-500 to-brand-700 p-6 text-white text-center print:bg-brand-600">
            <div className="inline-flex w-14 h-14 rounded-2xl bg-white/20 items-center justify-center mb-3">
              <UtensilsCrossed className="w-7 h-7" />
            </div>
            <h1 className="font-display text-2xl font-bold text-brand-700 dark:text-brand-300">Unitech Restaurant</h1>
            <p className="text-white/80 text-sm">South Indian Kitchen</p>
            <p className="text-white/60 text-xs mt-1">4-109, Kankipadu, Vijayawada</p>
          </div>

          {/* Invoice meta */}
          <div className="p-6 border-b border-zinc-200 dark:border-zinc-800">
            <div className="flex justify-between items-start">
              <div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">{paid ? t('bill_receipt_number') : 'Invoice'}</p>
                <p className="font-mono font-bold text-zinc-900 dark:text-white">{order.invoice_number}</p>
              </div>
              <div className="text-right">
                <p className="text-xs text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">Date & Time</p>
                <p className="text-sm text-zinc-700 dark:text-zinc-300">
                  {new Date(order.created_at).toLocaleString('en-IN')}
                </p>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-4 text-sm">
              <div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">Customer</p>
                <p className="font-medium text-zinc-900 dark:text-white">{order.customer_name}</p>
              </div>
              <div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">Table Number</p>
                <p className="font-medium text-zinc-900 dark:text-white">Table {order.table_id}</p>
              </div>
              <div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">Seat(s)</p>
                <p className="font-medium text-zinc-900 dark:text-white">
                  {Array.isArray((order as Order & { selected_seats?: number[] }).selected_seats) &&
                  (order as Order & { selected_seats?: number[] }).selected_seats!.length > 0
                    ? (order as Order & { selected_seats?: number[] }).selected_seats!.map((s) => `Seat ${s}`).join(', ')
                    : '—'}
                </p>
              </div>
            </div>
          </div>

          {/* Items */}
          <div className="p-6">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800 text-left text-xs text-zinc-500 dark:text-zinc-400 uppercase">
                  <th className="pb-2 font-medium">Item</th>
                  <th className="pb-2 font-medium text-center">Qty</th>
                  <th className="pb-2 font-medium text-right">Price</th>
                  <th className="pb-2 font-medium text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="border-b border-zinc-100 dark:border-zinc-800/50">
                    <td className="py-2.5 text-zinc-900 dark:text-white">{item.name}</td>
                    <td className="py-2.5 text-center text-zinc-600 dark:text-zinc-400">{item.quantity}</td>
                    <td className="py-2.5 text-right text-zinc-600 dark:text-zinc-400">{formatCurrency(item.price)}</td>
                    <td className="py-2.5 text-right font-medium text-zinc-900 dark:text-white">
                      {formatCurrency(item.price * item.quantity)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Totals */}
            <div className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between text-zinc-500 dark:text-zinc-400">
                <span>Subtotal</span><span>{formatCurrency(order.subtotal)}</span>
              </div>
              <div className="flex justify-between text-zinc-500 dark:text-zinc-400">
                <span>GST (5%)</span><span>{formatCurrency(order.gst)}</span>
              </div>
              <div className="flex justify-between font-bold text-lg text-zinc-900 dark:text-white pt-2 border-t border-zinc-200 dark:border-zinc-800">
                <span>Grand Total</span><span className="text-brand-500">{formatCurrency(order.grand_total)}</span>
              </div>
              <div className="flex justify-between text-sm pt-2">
                <span className="text-zinc-500 dark:text-zinc-400">Payment Method</span>
                <span className={`font-medium ${paid ? 'text-emerald-500' : 'text-amber-500'}`}>
                  {paid ? order.payment_method : order.payment_status === 'refunded' ? t('bill_refunded') : order.payment_status === 'partially_paid' ? t('bill_partially_paid') : 'Pending'}
                </span>
              </div>
            </div>
          </div>

          {/* Footer */}
          <div className="px-6 pb-6 text-center">
            <p className="text-xs text-zinc-400">Thank you for dining with us!</p>
          </div>
        </motion.div>

        {/* Payment section */}
        {order.payment_status === 'refunded' ? (
          <p className="mt-6 text-center" role="status">{t('bill_refunded')}</p>
        ) : order.status === 'cancelled' ? null : !paid && !isStaff ? (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.2 }}
            className="mt-6 bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800 text-center space-y-4"
          >
            <div>
              <h3 className="font-semibold text-zinc-900 dark:text-white mb-1">{t('bill_ready_pay')}</h3>
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                Pay {formatCurrency(order.grand_total)} via UPI or Cash at Counter
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <a
                href={`upi://pay?pa=9347722858@ibl&pn=${encodeURIComponent('Unitech Restaurant')}&am=${Number(order.grand_total).toFixed(2)}&cu=INR&tr=${encodeURIComponent(order.id)}&tn=${encodeURIComponent('Restaurant Order Payment')}`}
                onClick={() => notify('UPI app opened. Payment will be marked Paid once verified.', 'info')}
                className="rounded-xl bg-brand-600 hover:bg-brand-700 px-5 py-3 text-sm font-semibold text-white transition"
              >
                Pay via UPI (PhonePe / GPay)
              </a>
              <button
                type="button"
                onClick={async () => {
                  const { error } = await supabase.rpc('select_cash_payment', {
                    p_order_id: order.id,
                    p_access_token: getOrderAccessToken(order.id),
                  });
                  if (error) {
                    notify('Could not select cash payment.', 'error');
                    return;
                  }
                  setOrder({ ...order, payment_method: 'cash', payment_status: 'pending' });
                  notify('Cash at counter selected. Please pay at the counter for admin confirmation.', 'info');
                }}
                className="rounded-xl bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 px-5 py-3 text-sm font-semibold text-zinc-900 dark:text-white transition"
              >
                Cash at Counter
              </button>
            </div>
            <p className="text-xs text-zinc-500">
              UPI ID: <span className="font-mono font-semibold">9347722858@ibl</span> · Status:{' '}
              {order.payment_method === 'cash' ? 'Cash Pending' : 'Awaiting Verification'}
            </p>
          </motion.div>
        ) : !paid ? (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.2 }}
            className="mt-6 bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800"
          >
            <h3 className="font-semibold text-zinc-900 dark:text-white">{t('bill_record_cash')}</h3>
            <div className="mt-4">
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5 block">
                {t('bill_cash_reference')}
              </label>
              <input
                value={paymentReference}
                onChange={(e) => setPaymentReference(e.target.value)}
                maxLength={120}
                className="w-full px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none text-sm text-zinc-900 dark:text-white"
              />
            </div>
            <button
              onClick={handlePay}
              disabled={paying}
              className="w-full mt-5 flex items-center justify-center gap-2 py-3.5 rounded-xl bg-gradient-to-r from-brand-500 to-brand-600 text-white font-semibold shadow-lg shadow-brand-500/30 hover:scale-[1.02] active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {paying ? (
                <>
                  <div className="w-5 h-5 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                  Saving...
                </>
              ) : (
                <>Confirm {formatCurrency(order.grand_total)} received<ArrowRight className="w-5 h-5" /></>
              )}
            </button>
          </motion.div>
        ) : !isStaff ? (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="mt-6 bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-zinc-900 dark:text-white">Pay {formatCurrency(order.grand_total)}</h3>
              <span className="text-xs font-mono text-zinc-500">ID: {order.id.slice(0, 8)}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <a
                href={`upi://pay?pa=9347722858@ibl&pn=${encodeURIComponent('Unitech Restaurant')}&am=${Number(order.grand_total).toFixed(2)}&cu=INR&tr=${encodeURIComponent(order.id)}&tn=${encodeURIComponent('Restaurant Order Payment')}`}
                onClick={() => notify('UPI app opened. Payment will be marked Paid once verified.', 'info')}
                className="flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold text-center transition"
              >
                Pay via UPI (PhonePe / GPay)
              </a>
              <button
                type="button"
                onClick={async () => {
                  const { error } = await supabase.rpc('select_cash_payment', {
                    p_order_id: order.id,
                    p_access_token: getOrderAccessToken(order.id),
                  });
                  if (error) {
                    notify('Could not select cash payment.', 'error');
                    return;
                  }
                  setOrder({ ...order, payment_method: 'cash', payment_status: 'pending' });
                  notify('Cash at counter selected. Please pay at the counter for admin confirmation.', 'info');
                }}
                className="flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-900 dark:text-white text-sm font-semibold transition"
              >
                Cash at Counter
              </button>
            </div>
            <p className="text-xs text-zinc-500 text-center">
              UPI ID: <span className="font-mono font-semibold">9347722858@ibl</span> · Status: {order.payment_method === 'cash' ? 'Cash Pending' : 'Awaiting Verification'}
            </p>
          </motion.div>
        ) : (
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            className="mt-6 bg-emerald-50 dark:bg-emerald-950/30 rounded-2xl p-6 border border-emerald-200 dark:border-emerald-800 text-center"
          >
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ type: 'spring', stiffness: 200, delay: 0.1 }}
              className="inline-flex w-16 h-16 rounded-full bg-emerald-500 items-center justify-center mb-3"
            >
              <CheckCircle2 className="w-9 h-9 text-white" />
            </motion.div>
            <h3 className="font-bold text-emerald-700 dark:text-emerald-300 text-lg">{t('bill_confirmed_heading')}</h3>
            <p className="text-sm text-emerald-600 dark:text-emerald-400 mt-1">
              {t('bill_confirmed')}
            </p>
          </motion.div>
        )}

        {paid && order.payment_status === 'paid' && items.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            className="mt-6 bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800 space-y-4 print:hidden"
          >
            <div>
              <h3 className="font-semibold text-zinc-900 dark:text-white">Rate Your Dishes</h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Verified order #{order.invoice_number} · Unlocked after payment
              </p>
            </div>
            <div className="space-y-4">
              {items.map((item) => {
                const currentRating = itemRatings[item.id] ?? 0;
                const isSubmitted = !!submittedReviews[item.id];
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-sm text-zinc-900 dark:text-white">
                        {item.item_name}
                      </span>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            disabled={isSubmitted}
                            onClick={() =>
                              setItemRatings((prev) => ({ ...prev, [item.id]: star }))
                            }
                            aria-label={`Rate ${item.item_name} ${star} stars`}
                            className="p-0.5 disabled:opacity-60"
                          >
                            <Star
                              className={`w-4 h-4 ${
                                star <= currentRating
                                  ? 'fill-amber-400 text-amber-400'
                                  : 'text-zinc-300 dark:text-zinc-600'
                              }`}
                            />
                          </button>
                        ))}
                      </div>
                    </div>
                    {!isSubmitted ? (
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={itemComments[item.id] ?? ''}
                          onChange={(e) =>
                            setItemComments((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder="Optional comment..."
                          className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-transparent px-3 py-1.5 text-xs text-zinc-900 dark:text-white"
                        />
                        <button
                          type="button"
                          disabled={submittingReviewId === item.id || currentRating === 0}
                          onClick={() => void handleSubmitItemReview(item)}
                          className="rounded-lg bg-brand-600 hover:bg-brand-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                        >
                          {submittingReviewId === item.id ? 'Saving...' : 'Submit'}
                        </button>
                      </div>
                    ) : (
                      <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                        Review submitted — thank you!
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </motion.div>
        )}

        {paid && getOrderAccessToken(order.id) && (
          <Link className="mt-4 inline-block text-brand-600 underline print:hidden" to={`/help?order=${order.id}`}>
            {t('feedback_title')}
          </Link>
        )}

        {/* Action buttons */}
        <div className="flex gap-3 mt-6 print:hidden">
          <button
            onClick={handlePrint}
            className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 font-semibold hover:bg-zinc-200 dark:hover:bg-zinc-700 transition"
          >
            <Printer className="w-5 h-5" /> {t('bill_print')}
          </button>
          <button
            onClick={handleDownload}
            className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 font-semibold hover:bg-zinc-200 dark:hover:bg-zinc-700 transition"
          >
            <Download className="w-5 h-5" /> {t('bill_download')}
          </button>
          <Link
            to="/"
            className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-brand-500 text-white font-semibold hover:scale-[1.02] transition-all"
          >
            <Receipt className="w-5 h-5" /> {t('bill_done')}
          </Link>
        </div>
      </div>
    </div>
  );
}
