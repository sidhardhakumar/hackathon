import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { QRCodeSVG } from 'qrcode.react';
import { supabase } from '@/lib/supabase';
import type { RestaurantTable, TableStatus } from '@/lib/types';
import { useToast } from '@/context/ToastContext';
import { useAuth } from '@/context/AuthContext';
import {
  LayoutGrid, QrCode, X, Users, ChefHat, ArrowRight, Lock,
} from 'lucide-react';

const statusConfig: Record<TableStatus, { label: string; color: string; bg: string; dot: string }> = {
  available:     { label: 'Available', color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-500', dot: 'bg-emerald-500' },
  occupied:      { label: 'Occupied',  color: 'text-rose-600 dark:text-rose-400',       bg: 'bg-rose-500',    dot: 'bg-rose-500' },
  waiting_bill:  { label: 'Waiting for Bill', color: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-500', dot: 'bg-amber-500' },
  reserved:      { label: 'Reserved',   color: 'text-sky-600 dark:text-sky-400',         bg: 'bg-sky-500',      dot: 'bg-sky-500' },
};

export default function TableStatus({ embedded = false }: { embedded?: boolean }) {
  const { notify } = useToast();
  const { isAdmin, loading: authLoading } = useAuth();
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [qrTable, setQrTable] = useState<RestaurantTable | null>(null);
  const [baseUrl, setBaseUrl] = useState('');

  const fetchTables = async () => {
    setLoading(true);
    setFetchError(null);
    try {
      const { data, error } = await supabase.from('tables').select('*').order('id');
      if (error) {
        console.error('TableStatus tables fetch failed:', {
          code: error.code,
          message: error.message,
          details: error.details,
          hint: error.hint,
        });
        setFetchError(error.message || 'Could not load tables.');
        return;
      }
      if (data) setTables(data as RestaurantTable[]);
    } catch (err) {
      console.error('TableStatus tables fetch exception:', err);
      setFetchError(err instanceof Error ? err.message : 'Could not load tables.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Set VITE_SITE_URL to your production domain so printed QR codes never point at localhost/preview URLs.
    const configured = (import.meta.env.VITE_SITE_URL as string | undefined)?.trim().replace(/\/+$/, '');
    setBaseUrl(configured || window.location.origin);
    void fetchTables();

    const channel = supabase
      .channel('tables')
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'tables' },
        async () => {
          const { data } = await supabase.from('tables').select('*').order('id');
          if (data) setTables(data as RestaurantTable[]);
        }
      )
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'checkins' },
        async () => {
          const { data } = await supabase.from('tables').select('*').order('id');
          if (data) setTables(data as RestaurantTable[]);
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, []);

  const setTableStatus = async (id: number, status: TableStatus) => {
    if (!isAdmin) {
      notify('You do not have permission to change table status.', 'error');
      return;
    }

    const { error } = await supabase.rpc('set_table_status', {
      p_table_id: id,
      p_status: status,
    });

    if (!error) {
      notify(`Table ${id} marked as ${statusConfig[status].label}`, 'success');
      return;
    }

    console.error('set_table_status RPC error:', error);

    const isMissingRpc =
      error.code === 'PGRST202' ||
      error.code === '42883' ||
      error.message?.toLowerCase().includes('schema cache');
    const isActiveBooking = error.message?.toLowerCase().includes('active booking');

    if (isMissingRpc || isActiveBooking) {
      const { error: fallbackError } = await supabase
        .from('tables')
        .update({ status })
        .eq('id', id);

      if (!fallbackError) {
        notify(`Table ${id} marked as ${statusConfig[status].label}`, 'success');
        return;
      }
      console.error('tables update fallback error:', fallbackError);
      notify(fallbackError.message || 'Failed to update table status.', 'error');
      return;
    }

    if (error.code === '42501' || error.message?.toLowerCase().includes('not authorized')) {
      notify('You do not have permission to change table status.', 'error');
    } else {
      notify(error.message || 'Failed to update table status.', 'error');
    }
  };

  const counts = tables.reduce((acc, t) => {
    acc[t.status] = (acc[t.status] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  const qrModal = qrTable ? (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          onClick={() => setQrTable(null)}
          className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ scale: 0.9, y: 20 }}
            animate={{ scale: 1, y: 0 }}
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-zinc-900 rounded-3xl p-8 max-w-sm w-full text-center relative"
          >
            <button
              onClick={() => setQrTable(null)}
              className="absolute top-4 right-4 p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
            >
              <X className="w-5 h-5 text-zinc-400" />
            </button>
            <h3 className="font-display text-xl font-bold text-zinc-900 dark:text-white mb-1">
              Table {qrTable.id} QR Code
            </h3>
            <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-6">
              Customers scan this to check in
            </p>
            <div className="inline-block p-4 bg-white rounded-2xl border-2 border-zinc-100">
              <QRCodeSVG
                value={`${baseUrl}/table/${qrTable.id}`}
                size={200}
                level="M"
                fgColor="#09090b"
              />
            </div>
            <p className="text-xs text-zinc-400 mt-4 font-mono break-all">
              {baseUrl}/table/{qrTable.id}
            </p>
            <Link
              to={`/table/${qrTable.id}`}
              className="inline-flex items-center gap-2 mt-4 px-4 py-2 rounded-lg bg-brand-500 text-white text-sm font-semibold hover:scale-105 transition"
            >
              Open Table Page <ArrowRight className="w-4 h-4" />
            </Link>
          </motion.div>
        </motion.div>
  ) : null;

  if (!authLoading && !isAdmin) {
    return (
      <div className={embedded ? '' : 'pt-20 min-h-screen bg-zinc-50 dark:bg-zinc-950'}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
            <div>
              <h1 className="font-display text-3xl font-bold text-zinc-900 dark:text-white flex items-center gap-3">
                <span className="inline-flex w-11 h-11 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 items-center justify-center">
                  <LayoutGrid className="w-6 h-6 text-white" />
                </span>
                Table Status
              </h1>
              <p className="text-zinc-500 dark:text-zinc-400 mt-1">Live restaurant floor overview</p>
            </div>
          </div>

          <div className="bg-white dark:bg-zinc-900 rounded-2xl p-8 border border-zinc-200 dark:border-zinc-800 text-center mb-6">
            <div className="w-16 h-16 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mx-auto mb-4">
              <Lock className="w-8 h-8 text-zinc-300 dark:text-zinc-600" />
            </div>
            <h2 className="font-display text-lg font-bold text-zinc-900 dark:text-white mb-2">Admin Access Required</h2>
            <p className="text-zinc-500 dark:text-zinc-400 text-sm mb-6 max-w-md mx-auto">
              Only administrators can change table status. You can still view each table's QR code and check in below.
            </p>
            <Link to="/admin/login" className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-brand-500 text-white font-semibold hover:scale-105 transition-all">
              <Lock className="w-4 h-4" /> Admin Login
            </Link>
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-20">
              <div className="w-12 h-12 rounded-full border-4 border-zinc-200 dark:border-zinc-800 border-t-brand-500 animate-spin" />
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
              {tables.map((table) => {
                const cfg = statusConfig[table.status];
                return (
                  <div key={table.id} className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
                    <div className={`h-1.5 ${cfg.bg}`} />
                    <div className="p-4">
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-2xl font-bold text-zinc-900 dark:text-white">T{table.id}</span>
                        <span className={`w-3 h-3 rounded-full ${cfg.dot} animate-pulse`} />
                      </div>
                      <div className="flex items-center gap-1.5 text-sm mb-3">
                        <Users className="w-3.5 h-3.5 text-zinc-400" />
                        <span className="text-zinc-500 dark:text-zinc-400">{table.seats} seats</span>
                      </div>
                      <p className={`text-sm font-medium mb-3 ${cfg.color}`}>{cfg.label}</p>
                      <div className="flex gap-1.5">
                        <button
                          onClick={() => setQrTable(table)}
                          className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                          QR
                        </button>
                        <Link
                          to={`/table/${table.id}`}
                          className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-brand-500 text-xs font-semibold text-white hover:bg-brand-600 transition"
                        >
                          Check in
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {qrModal}
      </div>
    );
  }

  return (
    <div className={embedded ? '' : 'pt-20 min-h-screen bg-zinc-50 dark:bg-zinc-950'}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Header */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
          <div>
            <h1 className="font-display text-3xl font-bold text-zinc-900 dark:text-white flex items-center gap-3">
              <span className="inline-flex w-11 h-11 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 items-center justify-center">
                <LayoutGrid className="w-6 h-6 text-white" />
              </span>
              Table Status
            </h1>
            <p className="text-zinc-500 dark:text-zinc-400 mt-1">Live restaurant floor overview</p>
          </div>
          <Link
            to="/chef"
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-sm font-medium text-zinc-700 dark:text-zinc-200 hover:scale-105 transition"
          >
            <ChefHat className="w-4 h-4" />
            Chef Dashboard
          </Link>
        </div>

        {/* Legend */}
        <div className="flex flex-wrap gap-4 mb-6">
          {(Object.keys(statusConfig) as TableStatus[]).map((s) => (
            <div key={s} className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
              <span className={`w-3 h-3 rounded-full ${statusConfig[s].bg}`} />
              <span className="text-sm text-zinc-600 dark:text-zinc-300">{statusConfig[s].label}</span>
              <span className="text-xs text-zinc-400">({counts[s] || 0})</span>
            </div>
          ))}
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="w-12 h-12 rounded-full border-4 border-zinc-200 dark:border-zinc-800 border-t-brand-500 animate-spin" />
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            {tables.map((table, i) => {
              const cfg = statusConfig[table.status];
              return (
                <motion.div
                  key={table.id}
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ delay: i * 0.03 }}
                  className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 overflow-hidden hover:shadow-xl transition-shadow"
                >
                  {/* Status bar */}
                  <div className={`h-1.5 ${cfg.bg}`} />

                  <div className="p-4">
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-2xl font-bold text-zinc-900 dark:text-white">
                        T{table.id}
                      </span>
                      <span className={`w-3 h-3 rounded-full ${cfg.dot} animate-pulse`} />
                    </div>

                    <div className="flex items-center gap-1.5 text-sm mb-3">
                      <Users className="w-3.5 h-3.5 text-zinc-400" />
                      <span className="text-zinc-500 dark:text-zinc-400">{table.seats} seats</span>
                    </div>

                    <p className={`text-sm font-medium mb-3 ${cfg.color}`}>{cfg.label}</p>

                    {/* Actions */}
                    <div className="flex gap-1.5">
                      <button
                        onClick={() => setQrTable(table)}
                        className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition"
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        QR
                      </button>
                      <select
                        value={table.status}
                        onChange={(e) => setTableStatus(table.id, e.target.value as TableStatus)}
                        className="flex-1 text-xs rounded-lg bg-zinc-100 dark:bg-zinc-800 border-0 text-zinc-600 dark:text-zinc-300 px-1.5 py-1.5 focus:outline-none cursor-pointer"
                      >
                        {(Object.keys(statusConfig) as TableStatus[]).map((s) => (
                          <option key={s} value={s}>{statusConfig[s].label}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>
        )}
      </div>

      {qrModal}
    </div>
  );
}
