import { useNavigate, Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Minus, Plus, Trash2, ShoppingBag, ArrowRight, ArrowLeft } from 'lucide-react';
import { useCart } from '@/context/CartContext';
import { formatCurrency, calcTotals } from '@/lib/format';
import { useToast } from '@/context/ToastContext';
import { supabase } from '@/lib/supabase';
import { getOrderAccessToken, saveOrderAccessToken } from '@/lib/crypto';
import { useCallback, useState } from 'react';
import { useLanguage } from '@/context/LanguageContext';
import OrderSuccessOverlay from '@/components/OrderSuccessOverlay';

export default function Cart() {
  const { t } = useLanguage();
  const { items, updateQty, remove, clear, subtotal, count } = useCart();
  const navigate = useNavigate();
  const { notify } = useToast();
  const [instructions, setInstructions] = useState('');
  const [tableId] = useState<number>(() => {
    return parseInt(localStorage.getItem('tableId') || '0', 10);
  });
  const [customerName] = useState(() => localStorage.getItem('customerName') || 'Guest');
  const [placing, setPlacing] = useState(false);
  const [confirmedOrderId, setConfirmedOrderId] = useState<string | null>(null);

  const handleSuccessComplete = useCallback(() => {
    if (!confirmedOrderId) return;
    const targetId = confirmedOrderId;
    setConfirmedOrderId(null);
    navigate(`/track/${targetId}`);
  }, [confirmedOrderId, navigate]);

  const { gst, grandTotal } = calcTotals(subtotal);

  const handlePlaceOrder = async () => {
    if (!tableId) {
      notify('Please scan the QR code on your table to check in first.', 'error');
      return;
    }
    if (items.length === 0) return;

    setPlacing(true);
    try {
      const orderItems = items.map((ci) => ({
        menu_item_id: ci.item.id,
        quantity: ci.quantity,
      }));

      const lastOrderId = localStorage.getItem('lastOrderId');
      const existingToken = lastOrderId ? getOrderAccessToken(lastOrderId) : null;

      let { data, error } = await supabase.rpc('place_order_secure', {
        p_table_id: tableId,
        p_customer_name: customerName,
        p_special_instructions: instructions,
        p_items: orderItems,
        p_hold_token: sessionStorage.getItem('spicy-table-hold'),
        p_existing_order_id: lastOrderId ?? null,
        p_access_token: existingToken ?? null,
      });

      if (error && (error.code === 'PGRST202' || error.message?.includes('schema cache'))) {
        ({ data, error } = await supabase.rpc('place_order_secure', {
          p_table_id: tableId,
          p_customer_name: customerName,
          p_special_instructions: instructions,
          p_items: orderItems,
          p_hold_token: sessionStorage.getItem('spicy-table-hold'),
        }));
      }

      const result = data as { order_id?: string; access_token?: string; appended?: boolean } | null;
      const orderId = result?.order_id;
      const accessToken = result?.access_token;

      if (error || !orderId) {
        if (error) {
          console.error('place_order_secure failed:', {
            code: error.code,
            message: error.message,
            details: error.details,
            hint: error.hint,
          });
        }
        if (error?.message?.includes('Bill already generated')) {
          localStorage.removeItem('lastOrderId');
        }
        const msg = error?.message?.includes('Bill already generated')
          ? 'Bill already generated for this session. Please book an available seat to place a new order.'
          : error?.code === 'PT409'
            ? t('hold_expired')
            : error?.message
              ? `${error.code ? `[${error.code}] ` : ''}${error.message}`
              : 'Failed to place order (missing order_id or access_token).';
        notify(msg, 'error');
        setPlacing(false);
        return;
      }

      if (accessToken) {
        saveOrderAccessToken(orderId, accessToken);
      }
      localStorage.setItem('lastOrderId', orderId);
      sessionStorage.removeItem('spicy-table-hold');
      clear();
      notify(
        result?.appended
          ? 'Items added to your running bill!'
          : 'Order placed! The kitchen has been notified.',
        'success',
      );
      setConfirmedOrderId(orderId);
    } catch (err) {
      console.error('place_order_secure exception:', err);
      const errMsg = err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.';
      notify(errMsg, 'error');
    }
    setPlacing(false);
  };

  if (confirmedOrderId) {
    return (
      <OrderSuccessOverlay
        orderId={confirmedOrderId}
        onComplete={handleSuccessComplete}
      />
    );
  }

  if (count === 0) {
    return (
      <div className="pt-20 min-h-screen flex items-center justify-center px-4">
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          className="text-center max-w-sm"
        >
          <div className="w-24 h-24 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mx-auto mb-6">
            <ShoppingBag className="w-12 h-12 text-zinc-300 dark:text-zinc-600" />
          </div>
          <h2 className="font-display text-2xl font-bold text-zinc-900 dark:text-white mb-2">
            {t('cart_empty')}
          </h2>
          <p className="text-zinc-500 dark:text-zinc-400 mb-6">
            {t('cart_empty_sub')}
          </p>
          <Link
            to="/menu"
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-brand-500 text-white font-semibold hover:scale-105 transition-all"
          >
            {t('browse_menu')}
            <ArrowRight className="w-5 h-5" />
          </Link>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="pt-20 min-h-screen">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <h1 className="font-display text-3xl font-bold text-zinc-900 dark:text-white mb-6">
          {t('cart_title')}
        </h1>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Items */}
          <div className="lg:col-span-2 space-y-3">
            <AnimatePresence>
              {items.map((ci) => (
                <motion.div
                  key={ci.item.id}
                  layout
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, x: -50 }}
                  className="flex items-center gap-4 bg-white dark:bg-zinc-900 rounded-2xl p-4 border border-zinc-200 dark:border-zinc-800"
                >
                  {ci.item.image_url ? (
                    <img
                      src={ci.item.image_url}
                      alt={ci.item.name}
                      loading="lazy"
                      className="w-16 h-16 rounded-xl object-cover shrink-0"
                    />
                  ) : (
                    <div className={`w-16 h-16 rounded-xl bg-gradient-to-br ${ci.item.gradient} shrink-0`} />
                  )}
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-zinc-900 dark:text-white truncate">{ci.item.name}</h3>
                    <p className="text-sm text-zinc-500 dark:text-zinc-400">{formatCurrency(ci.item.price)} each</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => updateQty(ci.item.id, ci.quantity - 1)}
                      className="w-8 h-8 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center hover:bg-zinc-200 dark:hover:bg-zinc-700 transition"
                    >
                      <Minus className="w-4 h-4" />
                    </button>
                    <span className="w-8 text-center font-semibold text-zinc-900 dark:text-white">{ci.quantity}</span>
                    <button
                      onClick={() => updateQty(ci.item.id, ci.quantity + 1)}
                      className="w-8 h-8 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center hover:bg-zinc-200 dark:hover:bg-zinc-700 transition"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="text-right">
                    <p className="font-bold text-zinc-900 dark:text-white">
                      {formatCurrency(ci.item.price * ci.quantity)}
                    </p>
                    <button
                      onClick={() => remove(ci.item.id)}
                      className="text-rose-400 hover:text-rose-500 text-xs mt-1 flex items-center gap-1 ml-auto"
                    >
                      <Trash2 className="w-3 h-3" /> Remove
                    </button>
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>

            {/* Special instructions */}
            <div className="bg-white dark:bg-zinc-900 rounded-2xl p-4 border border-zinc-200 dark:border-zinc-800">
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5 block">
                {t('cart_instructions')}
              </label>
              <textarea
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                rows={2}
                placeholder="e.g. less spicy, no onion, extra chutney..."
                className="w-full px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none text-sm text-zinc-900 dark:text-white resize-none"
              />
            </div>

            <button
              onClick={clear}
              className="text-sm text-rose-400 hover:text-rose-500 flex items-center gap-1"
            >
              <Trash2 className="w-4 h-4" /> {t('cart_clear')}
            </button>
          </div>

          {/* Summary */}
          <div className="lg:col-span-1">
            <div className="bg-white dark:bg-zinc-900 rounded-2xl p-5 border border-zinc-200 dark:border-zinc-800 sticky top-24">
              <h3 className="font-semibold text-zinc-900 dark:text-white mb-4">{t('cart_summary')}</h3>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between text-zinc-600 dark:text-zinc-400">
                  <span>{t('cart_items')} ({count})</span>
                  <span>{formatCurrency(subtotal)}</span>
                </div>
                <div className="flex justify-between text-zinc-600 dark:text-zinc-400">
                  <span>{t('cart_gst')}</span>
                  <span>{formatCurrency(gst)}</span>
                </div>
                <div className="border-t border-zinc-200 dark:border-zinc-800 pt-3 flex justify-between font-bold text-zinc-900 dark:text-white">
                  <span>{t('cart_grand_total')}</span>
                  <span className="text-lg text-brand-500">{formatCurrency(grandTotal)}</span>
                </div>
              </div>

              {tableId ? (
                <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-3 text-center">
                  Table {tableId} · {customerName}
                </p>
              ) : (
                <Link to="/checkin" className="text-xs text-amber-500 underline mt-3 text-center block">
                  No table selected — tap to check in
                </Link>
              )}

              <button
                onClick={handlePlaceOrder}
                disabled={placing || !tableId}
                className="w-full mt-4 flex items-center justify-center gap-2 py-3 rounded-xl bg-gradient-to-r from-brand-500 to-brand-600 text-white font-semibold shadow-lg shadow-brand-500/30 hover:scale-[1.02] active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {placing ? t('cart_placing') : t('cart_place_order')}
                {!placing && <ArrowRight className="w-5 h-5" />}
              </button>



              <Link
                to="/menu"
                className="w-full mt-2 flex items-center justify-center gap-2 py-2.5 rounded-xl text-zinc-500 dark:text-zinc-400 text-sm font-medium hover:text-zinc-700 dark:hover:text-zinc-200 transition"
              >
                <ArrowLeft className="w-4 h-4" /> {t('cart_continue')}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
