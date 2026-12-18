import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { QrCode, Users, ArrowRight } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import type { RestaurantTable } from '@/lib/types';
import { useLanguage } from '@/context/LanguageContext';

interface TableWithSeats extends RestaurantTable {
  totalSeats: number;
  occupiedSeats: number[];
  availableSeats: number;
}

export default function SelectTable() {
  const { t } = useLanguage();
  const [tables, setTables] = useState<TableWithSeats[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const loadTables = async () => {
      try {
        const { data, error } = await supabase.from('tables').select('*').order('id');
        if (cancelled) return;
        if (error) {
          console.error('SelectTable tables fetch failed:', {
            code: error.code,
            message: error.message,
            details: error.details,
            hint: error.hint,
          });
          setFailed(true);
          return;
        }
        const rawTables = (data ?? []) as RestaurantTable[];
        const withSeats = await Promise.all(
          rawTables.map(async (tbl) => {
            const fallbackTotal = tbl.seats || 4;
            try {
              const { data: seatData, error: seatErr } = await supabase.rpc('get_table_seat_status', {
                p_table_id: tbl.id,
              });
              if (!seatErr && seatData) {
                const s = seatData as { total_seats?: number; occupied_seats?: number[] };
                const total = s.total_seats ?? fallbackTotal;
                const occupied = Array.isArray(s.occupied_seats) ? s.occupied_seats : [];
                return {
                  ...tbl,
                  totalSeats: total,
                  occupiedSeats: occupied,
                  availableSeats: Math.max(0, total - occupied.length),
                };
              }
            } catch {
              // Fall back to table status if RPC is unavailable
            }
            const occupied =
              tbl.status !== 'available'
                ? Array.from({ length: fallbackTotal }, (_, idx) => idx + 1)
                : [];
            return {
              ...tbl,
              totalSeats: fallbackTotal,
              occupiedSeats: occupied,
              availableSeats: Math.max(0, fallbackTotal - occupied.length),
            };
          })
        );
        if (!cancelled) setTables(withSeats);
      } catch (err) {
        console.error('SelectTable tables fetch exception:', err);
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadTables();
    const channel = supabase
      .channel('select-table-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'checkins' }, () => void loadTables())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tables' }, () => void loadTables())
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, []);

  return (
    <div className="pt-20 min-h-screen">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="text-center mb-8">
          <div className="inline-flex w-14 h-14 rounded-2xl bg-gradient-to-br from-brand-400 to-brand-600 items-center justify-center mb-3">
            <QrCode className="w-7 h-7 text-white" />
          </div>
          <h1 className="font-display text-3xl font-bold text-zinc-900 dark:text-white">{t('checkin_title')}</h1>
          <p className="text-zinc-500 dark:text-zinc-400 mt-2">
            {t('checkin_sub')}
          </p>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="w-12 h-12 rounded-full border-4 border-zinc-200 dark:border-zinc-800 border-t-brand-500 animate-spin" />
          </div>
        ) : failed || tables.length === 0 ? (
          <div className="text-center py-16 space-y-4">
            <p className="text-zinc-500 dark:text-zinc-400">
              We couldn&apos;t load the tables right now. Please scan the QR code on your table or ask our staff for help.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold transition"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            {tables.map((tbl, i) => {
              const isFullyReserved = tbl.availableSeats === 0;
              return (
                <motion.div
                  key={tbl.id}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ delay: i * 0.03 }}
                >
                  {!isFullyReserved ? (
                    <Link
                      to={`/table/${tbl.id}`}
                      className="block bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 p-4 hover:shadow-xl hover:scale-[1.03] transition-all"
                    >
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-2xl font-bold text-zinc-900 dark:text-white">T{tbl.id}</span>
                        <span className="w-3 h-3 rounded-full bg-emerald-500" />
                      </div>
                      <div className="flex items-center gap-1.5 text-sm text-zinc-500 dark:text-zinc-400 mb-2">
                        <Users className="w-3.5 h-3.5" /> {tbl.availableSeats}/{tbl.totalSeats} seats free
                      </div>
                      <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">Available</p>
                      <span className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-brand-500">
                        Check in <ArrowRight className="w-3.5 h-3.5" />
                      </span>
                    </Link>
                  ) : (
                    <div
                      aria-disabled="true"
                      className="rounded-2xl border border-zinc-300 dark:border-zinc-700 bg-zinc-200/80 dark:bg-zinc-800/80 text-zinc-500 dark:text-zinc-400 p-4 cursor-not-allowed opacity-80"
                    >
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-2xl font-bold">T{tbl.id}</span>
                        <span className="w-3 h-3 rounded-full bg-zinc-400 dark:bg-zinc-600" />
                      </div>
                      <div className="flex items-center gap-1.5 text-sm mb-2">
                        <Users className="w-3.5 h-3.5" /> 0/{tbl.totalSeats} seats free
                      </div>
                      <p className="text-xs font-medium">Fully Reserved / Not Available</p>
                    </div>
                  )}
                </motion.div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
