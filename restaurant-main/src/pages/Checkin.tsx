import { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import StartOrderingOverlay from '@/components/StartOrderingOverlay';
import { motion } from 'framer-motion';
import { supabase } from '@/lib/supabase';
import { encryptForAdminIfConfigured } from '@/lib/orders';
import { useToast } from '@/context/ToastContext';
import { UtensilsCrossed, QrCode, ArrowRight, User, Phone, Calendar, Hash } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { verifyDeviceInGeofence } from '@/lib/geofence';

interface Props {
  onCheckin: (tableId: number, name: string) => void;
}

export default function Checkin({ onCheckin }: Props) {
  const { tableId } = useParams<{ tableId: string }>();
  const navigate = useNavigate();
  const { notify } = useToast();
  const { isAdmin } = useAuth();
  const { t } = useLanguage();
  const [table, setTable] = useState<number | null>(null);
  const [totalSeats, setTotalSeats] = useState<number>(4);
  const [occupiedSeats, setOccupiedSeats] = useState<number[]>([]);
  const [selectedSeats, setSelectedSeats] = useState<number[]>([]);
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [dob, setDob] = useState('');
  const [loading, setLoading] = useState(false);
  const [showIntro, setShowIntro] = useState(false);
  const [introDataReady, setIntroDataReady] = useState(false);
  const [error, setError] = useState('');

  const handleIntroComplete = useCallback(() => {
    setShowIntro(false);
    navigate('/menu');
  }, [navigate]);

  useEffect(() => {
    setTable(null);
    setError('');
    if (!tableId) return;
    const id = Number(tableId);
    if (!Number.isInteger(id) || id <= 0) {
      setError('That table link looks invalid. Please scan the QR code on your table again.');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { data, error: lookupError } = await supabase
          .from('tables')
          .select('id, seats, status')
          .eq('id', id)
          .maybeSingle();
        if (cancelled) return;
        if (lookupError) {
          setError('Could not verify this table. Please check your connection and try again.');
          return;
        }
        if (!data) {
          setError(`Table ${id} doesn't exist. Please scan the QR code on your table again.`);
          return;
        }

        let seatData: unknown = null;
        try {
          const { data: status, error: statusError } = await supabase.rpc(
            'get_table_seat_status',
            { p_table_id: id }
          );
          if (statusError) {
            notify('Live seat availability is unavailable. The server will verify your seat when you continue.', 'info');
          } else {
            seatData = status;
          }
        } catch {
          if (cancelled) return;
          notify('Live seat availability is unavailable. The server will verify your seat when you continue.', 'info');
        }
        if (cancelled) return;

        const s = seatData as { total_seats?: number; occupied_seats?: number[] } | null;
        const seats = s?.total_seats ?? (data as { seats?: number }).seats ?? 4;
        const occupied = Array.isArray(s?.occupied_seats) ? s.occupied_seats
          : data.status !== 'available' ? Array.from({ length: seats }, (_, index) => index + 1) : [];
        const firstAvailableSeat = Array.from({ length: seats }, (_, index) => index + 1)
          .find((seat) => !occupied.includes(seat));

        setTable(id);
        setTotalSeats(seats);
        setOccupiedSeats(occupied);
        setSelectedSeats(firstAvailableSeat ? [firstAvailableSeat] : []);
      } catch {
        if (!cancelled) {
          setError('Could not load this table because of a connection problem. Please try again.');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [tableId, notify]);

  // Realtime seat availability sync while on the Checkin page
  useEffect(() => {
    if (!table) return;
    let active = true;
    const refreshSeats = async () => {
      const { data: status, error: statusErr } = await supabase.rpc('get_table_seat_status', {
        p_table_id: table,
      });
      if (!active || statusErr || !status) return;
      const s = status as { total_seats?: number; occupied_seats?: number[] };
      if (Array.isArray(s.occupied_seats)) {
        setOccupiedSeats(s.occupied_seats);
        setSelectedSeats((prev) => prev.filter((seat) => !s.occupied_seats!.includes(seat)));
      }
      if (typeof s.total_seats === 'number') setTotalSeats(s.total_seats);
    };

    const channel = supabase
      .channel(`checkin-seats-${table}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'checkins', filter: `table_id=eq.${table}` },
        () => { void refreshSeats(); }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tables', filter: `id=eq.${table}` },
        () => { void refreshSeats(); }
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [table]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const trimmedName = name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 80) {
      setError('Please enter your name (2–80 characters).');
      return;
    }
    if (/[<>]/.test(trimmedName)) {
      setError('Please remove < and > from your name.');
      return;
    }
    if (!/^\d{10}$/.test(mobile)) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }
    const now = new Date();
    const today = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
    if (dob && (dob < '1900-01-01' || dob > today)) {
      setError('Please enter a date of birth between January 1, 1900 and today.');
      return;
    }
    if (!table) {
      setError('Table number is missing. Please scan the QR code again.');
      return;
    }
    if (selectedSeats.length === 0) {
      setError('Please select at least one available seat.');
      return;
    }

    setLoading(true);
    setShowIntro(true);
    setIntroDataReady(false);
    try {
      // Fail-closed GPS geofence verification before check-in/booking
      const geo = await verifyDeviceInGeofence();
      if (!geo.allowed) {
        setShowIntro(false);
        setError(geo.message);
        return;
      }

      // Recheck live seat availability before confirming booking
      try {
        const { data: latestStatus, error: statusErr } = await supabase.rpc(
          'get_table_seat_status',
          { p_table_id: table }
        );
        const latest = latestStatus as { total_seats?: number; occupied_seats?: number[] } | null;
        if (!statusErr && latest && Array.isArray(latest.occupied_seats)) {
          const latestOccupied = latest.occupied_seats;
          const conflict = selectedSeats.some((s) => latestOccupied.includes(s));
          if (conflict) {
            const seats = latest.total_seats ?? totalSeats;
            const firstAvailable = Array.from({ length: seats }, (_, i) => i + 1)
              .find((s) => !latestOccupied.includes(s));
            setOccupiedSeats(latestOccupied);
            setSelectedSeats(firstAvailable ? [firstAvailable] : []);
            setShowIntro(false);
            setError(
              firstAvailable
                ? 'One or more selected seats were just booked. Please select from the remaining available seats.'
                : 'All seats in this table are currently booked.'
            );
            return;
          }
        }
      } catch {
        // Proceed to atomic check_in_customer which enforces lock & availability on the server
      }

      const e2eePayload = await encryptForAdminIfConfigured({
        mobile,
        dob: dob || null,
        table_id: table,
        checked_in_at: new Date().toISOString(),
      });

      const { data: hold, error: rpcError } = await supabase.rpc('check_in_customer', {
        p_table_id: table,
        p_customer_name: trimmedName,
        p_mobile: mobile,
        p_dob: dob || null,
        p_e2ee_payload: e2eePayload,
        p_selected_seats: selectedSeats,
      });

      if (rpcError) {
        setShowIntro(false);
        const msg = rpcError.message || '';
        let seatConflictMessage = 'That seat was just taken. Please refresh the page and select an available seat.';
        if (/Table already occupied/i.test(msg)) {
          setError('This table is currently occupied. Please choose another table or ask restaurant staff for help.');
          return;
        }
        if (/already occupied/i.test(msg)) {
          try {
            const { data: refreshedSeatData, error: refreshError } = await supabase.rpc(
              'get_table_seat_status',
              { p_table_id: table }
            );
            const refreshed = refreshedSeatData as {
              total_seats?: number;
              occupied_seats?: number[];
            } | null;
            if (!refreshError && refreshed && Array.isArray(refreshed.occupied_seats)) {
              const occupied = refreshed.occupied_seats;
              const seats = refreshed.total_seats ?? totalSeats;
              const firstAvailableSeat = Array.from(
                { length: seats },
                (_, index) => index + 1
              ).find((seat) => !occupied.includes(seat));
              setOccupiedSeats(occupied);
              setSelectedSeats(firstAvailableSeat ? [firstAvailableSeat] : []);
              seatConflictMessage = firstAvailableSeat
                ? 'That seat was just taken. We selected another available seat; please try again.'
                : 'All seats in this table are currently booked.';
            } else {
              seatConflictMessage = 'That seat was just taken, but availability could not be refreshed. Please reload and try again.';
            }
          } catch {
            seatConflictMessage = 'That seat was just taken, but availability could not be refreshed. Please reload and try again.';
          }
        }
        setError(
          /Invalid mobile/i.test(msg) ? 'Please enter a valid 10-digit mobile number.'
          : /Name must be/i.test(msg) ? 'Please enter your name (2–80 characters).'
          : /Invalid date/i.test(msg) ? 'Please enter a date of birth between January 1, 1900 and today.'
          : /At least one seat/i.test(msg) ? 'Please select at least one available seat.'
          : /already occupied/i.test(msg) ? seatConflictMessage
          : /Table not found/i.test(msg) ? 'That table doesn\'t exist. Please scan the QR code again.'
          : /function .*check_in_customer.* does not exist|schema cache|PGRST202/i.test(msg)
            ? 'The check-in service is not ready. Please contact restaurant staff.'
            : 'Check-in failed. Please try again or ask restaurant staff for help.'
        );
        return;
      }

      if (!hold || typeof hold.hold_token !== 'string') {
        setShowIntro(false);
        setError(t('hold_expired'));
        return;
      }
      sessionStorage.setItem('spicy-table-hold', hold.hold_token);
      notify(`Welcome, ${trimmedName}!`, 'success');
      onCheckin(table, trimmedName);
      setIntroDataReady(true);
    } catch {
      setShowIntro(false);
      setError('Could not complete check-in because of a connection problem. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <StartOrderingOverlay
        visible={showIntro}
        isDataReady={introDataReady}
        onComplete={handleIntroComplete}
      />
      <div className="min-h-screen pt-20 flex items-center justify-center px-4 py-12">
      <motion.div
        initial={{ opacity: 0, y: 30 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md"
      >
        <div className="bg-white dark:bg-zinc-900 rounded-3xl border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden">
          {/* Header */}
          <div className="bg-gradient-to-br from-brand-500 to-brand-700 p-8 text-center">
            <motion.div
              animate={{ rotate: [0, -10, 10, 0] }}
              transition={{ duration: 2, repeat: Infinity, repeatDelay: 3 }}
              className="inline-flex w-16 h-16 rounded-2xl bg-white/20 backdrop-blur items-center justify-center mb-4"
            >
              <UtensilsCrossed className="w-8 h-8 text-white" />
            </motion.div>
            <h1 className="font-display text-2xl font-bold text-white">{t('checkin_welcome')}</h1>
            <p className="text-white/80 text-sm mt-1">{t('checkin_kitchen')}</p>
          </div>

          {/* Table indicator */}
          {table ? (
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              className="flex items-center justify-center gap-2 py-4 bg-emerald-50 dark:bg-emerald-950/30 border-b border-zinc-200 dark:border-zinc-800"
            >
              <QrCode className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              <span className="text-sm font-medium text-emerald-700 dark:text-emerald-300">
                Table {table} detected automatically
              </span>
            </motion.div>
          ) : (
            <div className="py-4 bg-amber-50 dark:bg-amber-950/30 border-b border-zinc-200 dark:border-zinc-800 text-center">
              <p className="text-sm text-amber-700 dark:text-amber-300">
                No table detected. Please scan the QR code on your table.
              </p>
              <Link to="/checkin" className="text-xs text-brand-500 underline mt-1 inline-block">
                Or select a table manually
              </Link>
              {isAdmin && (
                <Link to="/admin" className="text-xs text-zinc-500 underline mt-1 inline-block ml-2">
                  Admin Dashboard
                </Link>
              )}
            </div>
          )}

          {/* Form */}
          <form onSubmit={handleSubmit} className="p-6 space-y-4">
            <div>
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5 block">
                Full Name
              </label>
              <div className="relative">
                <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                  placeholder="e.g. Arjun Reddy"
                  className="w-full pl-10 pr-3 py-2.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20 text-sm text-zinc-900 dark:text-white transition"
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5 block">
                Mobile Number
              </label>
              <div className="relative">
                <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
                <input
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value.replace(/\D/g, '').slice(0, 10))}
                  placeholder="10-digit number"
                  className="w-full pl-10 pr-3 py-2.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20 text-sm text-zinc-900 dark:text-white transition"
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5 block">
                Date of Birth (optional)
              </label>
              <div className="relative">
                <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
                <input
                  type="date"
                  value={dob}
                  onChange={(e) => setDob(e.target.value)}
                  className="w-full pl-10 pr-3 py-2.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20 text-sm text-zinc-900 dark:text-white transition"
                />
              </div>
            </div>

            {table && (
              <>
                <div>
                  <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5 block">
                    {t('checkin_table_num')}
                  </label>
                  <div className="relative">
                    <Hash className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
                    <input
                      value={table}
                      disabled
                      className="w-full pl-10 pr-3 py-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-sm font-semibold text-emerald-700 dark:text-emerald-300"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      {t('checkin_seats_title')} ({selectedSeats.length}/{totalSeats})
                    </label>
                    <div className="flex gap-2 text-[10px] text-zinc-500">
                      <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-emerald-500" /> {t('checkin_seats_available')}</span>
                      <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-blue-500" /> {t('checkin_seats_selected')}</span>
                      <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-rose-500" /> {t('checkin_seats_occupied')}</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {Array.from({ length: totalSeats }, (_, idx) => idx + 1).map((seatNum) => {
                      const isOccupied = occupiedSeats.includes(seatNum);
                      const isSelected = selectedSeats.includes(seatNum);
                      return (
                        <label
                          key={seatNum}
                          className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-medium transition ${
                            isOccupied
                              ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-900 text-rose-500 dark:text-rose-400 cursor-not-allowed'
                              : isSelected
                                ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-500 text-blue-700 dark:text-blue-300 cursor-pointer'
                                : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 cursor-pointer hover:border-emerald-500'
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={isOccupied}
                            checked={isSelected}
                            onChange={() =>
                              setSelectedSeats((prev) =>
                                prev.includes(seatNum) ? prev.filter((s) => s !== seatNum) : [...prev, seatNum]
                              )
                            }
                            className="accent-blue-500"
                          />
                          <span>{t('checkin_seat_label')} {seatNum}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {error && (
              <p className="text-sm text-rose-500 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 rounded-lg">{error}</p>
            )}

            <button
              type="submit"
              disabled={loading || !table || occupiedSeats.length >= totalSeats}
              className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-gradient-to-r from-brand-500 to-brand-600 text-white font-semibold shadow-lg shadow-brand-500/30 hover:scale-[1.02] active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? t('checkin_checking_in') : t('checkin_start_ordering')}
              {!loading && <ArrowRight className="w-5 h-5" />}
            </button>
          </form>
        </div>
      </motion.div>
    </div>
    </>
  );
}
