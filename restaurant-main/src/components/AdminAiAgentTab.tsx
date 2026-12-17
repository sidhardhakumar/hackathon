import { useLanguage } from '@/context/LanguageContext';
import { useCallback, useEffect, useState } from 'react';
import {
  Bot, TrendingUp, DollarSign, ShieldCheck, MessageCircle, Download,
  Plus, Trash2, Sparkles, Clock, IndianRupee, CheckCircle2, FileText,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useToast } from '@/context/ToastContext';
import { formatCurrency, timeAgo } from '@/lib/format';
import {
  downloadGraphicalSvgReport,
  forecastNext7Days,
  getShiftBreakdown,
  type AiAnalyticsData,
} from '@/lib/aiAnalytics';

const insightFocuses = ['overview', 'popular', 'peak', 'trend', 'feedback'] as const;
type InsightFocus = typeof insightFocuses[number];
interface InsightResult {
  focus: InsightFocus;
  starts_at: string;
  ends_at: string;
  orders: number;
  items: { name: string; quantity: number }[];
  hours: { hour: number; orders: number }[];
  series: { day: string; orders: number }[];
  feedback: { count: number; complaints: number; severe: number; average: number | null };
  insufficient: boolean;
  recommendation?: 'staff_peak' | 'prep_popular' | 'review_feedback' | 'collect_more';
}

export default function AdminAiAgentTab() {
  const { notify } = useToast();
  const { ta } = useLanguage();
  const [days, setDays] = useState<7 | 14 | 30>(30);
  const [data, setData] = useState<AiAnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);

  const [whatsappInput, setWhatsappInput] = useState('');
  const [savingWa, setSavingWa] = useState(false);

  const [focus, setFocus] = useState<InsightFocus>('overview');
  const [askingAi, setAskingAi] = useState(false);
  const [insight, setInsight] = useState<InsightResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);

  // Expense form with explicit confirmation
  const [expTitle, setExpTitle] = useState('');
  const [expCategory, setExpCategory] = useState<'ingredients' | 'staff' | 'utilities' | 'rent' | 'marketing' | 'other'>('ingredients');
  const [expAmount, setExpAmount] = useState('');
  const [confirmingExp, setConfirmingExp] = useState(false);
  const [savingExp, setSavingExp] = useState(false);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    const { data: res, error } = await supabase.rpc('get_admin_ai_analytics', { p_days: days });
    if (!error && res) {
      const parsed = res as AiAnalyticsData;
      setData(parsed);
      setWhatsappInput(parsed.whatsapp_number || '');
      setLoading(false);
      return;
    }

    setLoadError(true);
    setLoading(false);
  }, [days]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const handleSaveWhatsapp = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingWa(true);
    const { data: saved, error } = await supabase.rpc('set_admin_whatsapp', { p_phone: whatsappInput });
    setSavingWa(false);
    if (error || !saved) {
      notify('Enter a valid 10–15 digit WhatsApp number with country code.', 'error');
      return;
    }
    setWhatsappInput(String(saved));
    notify('Admin WhatsApp number updated.', 'success');
    void loadAnalytics();
  };

  const handleSendWhatsAppReport = async () => {
    if (!data) return;
    const { error } = await supabase.functions.invoke('send-admin-notification', {
      body: { action: 'daily_summary' },
    });
    notify(error ? ta('notify_queue_error') : ta('notify_report_queued'), error ? 'error' : 'success');
  };

  const handleAskAi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (askingAi) return;
    setAskingAi(true);
    setAiError(null);
    setInsight(null);
    try {
      const result = await supabase.functions.invoke('admin-ai-insights', { body: { days, focus } });
      if (result.error) throw result.error;
      if (!result.data) throw new Error(ta('ai_unavailable'));
      setInsight(result.data as InsightResult);
    } catch (err) {
      console.error('admin-ai-insights failed:', err);
      const message = err instanceof Error && err.message ? err.message : ta('ai_unavailable');
      setAiError(message);
    } finally {
      setAskingAi(false);
    }
  };

  const handleAddExpense = async () => {
    const parsed = Number(expAmount);
    if (!expTitle.trim() || !Number.isFinite(parsed) || parsed <= 0) {
      notify('Enter a valid expense title and amount.', 'error');
      return;
    }
    setSavingExp(true);
    const { error } = await supabase.rpc('add_expense', {
      p_title: expTitle.trim(),
      p_category: expCategory,
      p_amount: parsed,
    });
    setSavingExp(false);
    setConfirmingExp(false);
    if (error) {
      notify('Could not record expense.', 'error');
      return;
    }
    setExpTitle('');
    setExpAmount('');
    notify('Expense recorded & audited.', 'success');
    void loadAnalytics();
  };

  const handleDeleteExpense = async (id: string) => {
    if (!confirm('Delete this expense entry?')) return;
    const { error } = await supabase.rpc('delete_expense', { p_expense_id: id });
    if (error) {
      notify('Failed to delete expense.', 'error');
      return;
    }
    notify('Expense removed.', 'success');
    void loadAnalytics();
  };

  if (loadError) return <p role="alert">{ta('ai_unavailable')}</p>;
  if (loading || !data) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="w-10 h-10 rounded-full border-4 border-zinc-200 dark:border-zinc-800 border-t-brand-500 animate-spin" />
      </div>
    );
  }

  const { summary, today_hourly, daily_series, expenses, audit_logs } = data;
  const todayProfit = Number(summary.today_revenue) - Number(summary.today_expenses);
  const periodProfit = Number(summary.period_revenue) - Number(summary.period_expenses);
  const shifts = getShiftBreakdown(today_hourly);
  const { trendPct } = forecastNext7Days(daily_series);

  const maxHourRev = Math.max(...today_hourly.map((h) => Number(h.revenue)), 1);
  const recent14 = daily_series.slice(-14);
  const maxDailyVal = Math.max(...recent14.map((d) => Math.max(Number(d.revenue), Number(d.expenses))), 1);

  return (
    <div className="space-y-6">
      {/* Security & WhatsApp Control Bar */}
      <div className="bg-white dark:bg-zinc-900 rounded-2xl p-5 border border-zinc-200 dark:border-zinc-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-semibold text-zinc-900 dark:text-white text-sm flex items-center gap-2">
              Smart AI Analytics Agent
              <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-medium">
                {ta('ai_admin_only')}
              </span>
            </h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Analyzes real database records only. Never accesses payment gateways, credentials, or transaction execution.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg bg-zinc-100 dark:bg-zinc-800 p-0.5">
            {([7, 14, 30] as const).map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                  days === d ? 'bg-brand-500 text-white' : 'text-zinc-600 dark:text-zinc-300'
                }`}
              >
                {d}d
              </button>
            ))}
          </div>

          <form onSubmit={handleSaveWhatsapp} className="flex items-center gap-1.5">
            <input
              value={whatsappInput}
              onChange={(e) => setWhatsappInput(e.target.value)}
              placeholder="919876543210"
              className="w-36 px-2.5 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-xs font-mono text-zinc-900 dark:text-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingWa}
              className="px-2.5 py-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-semibold"
            >
              {savingWa ? '...' : 'Save WA'}
            </button>
          </form>

          <button
            onClick={() => void handleSendWhatsAppReport()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#25D366] text-white text-xs font-semibold hover:opacity-90 transition"
          >
            <MessageCircle className="w-3.5 h-3.5" /> {ta('notify_daily_report')}
          </button>

          <button
            onClick={() => downloadGraphicalSvgReport(data)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 text-xs font-semibold hover:bg-zinc-200 dark:hover:bg-zinc-700 transition"
          >
            <Download className="w-3.5 h-3.5" /> SVG Graph
          </button>
        </div>
      </div>

      {/* P&L KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Today Revenue', value: formatCurrency(Number(summary.today_revenue)), sub: `${summary.today_orders} orders`, icon: IndianRupee, color: 'from-emerald-400 to-emerald-600' },
          { label: 'Today Expenses', value: formatCurrency(Number(summary.today_expenses)), sub: 'Logged costs', icon: DollarSign, color: 'from-rose-400 to-rose-600' },
          { label: `Today Net ${todayProfit >= 0 ? 'Profit' : 'Loss'}`, value: formatCurrency(Math.abs(todayProfit)), sub: todayProfit >= 0 ? 'Positive' : 'Loss', icon: TrendingUp, color: todayProfit >= 0 ? 'from-brand-400 to-brand-600' : 'from-rose-500 to-red-700' },
          { label: `${days}d Net Profit`, value: formatCurrency(periodProfit), sub: `${trendPct >= 0 ? `+${trendPct}%` : `${trendPct}%`} vs prior 7d`, icon: Sparkles, color: 'from-sky-400 to-sky-600' },
        ].map((k, i) => (
          <div key={i} className="bg-white dark:bg-zinc-900 rounded-2xl p-4 border border-zinc-200 dark:border-zinc-800">
            <div className={`w-9 h-9 rounded-xl bg-gradient-to-br ${k.color} flex items-center justify-center mb-2.5`}>
              <k.icon className="w-4 h-4 text-white" />
            </div>
            <p className="text-xl font-bold text-zinc-900 dark:text-white">{k.value}</p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">{k.label} · {k.sub}</p>
          </div>
        ))}
      </div>

      {/* Morning-to-Evening Chart + 14d Revenue vs Expenses */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-zinc-900 rounded-2xl p-5 border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-between mb-3">
            <h4 className="font-semibold text-sm text-zinc-900 dark:text-white flex items-center gap-2">
              <Clock className="w-4 h-4 text-brand-500" />
              Today: Morning to Evening (6 AM – 11 PM)
            </h4>
            <span className="text-[11px] text-zinc-400">
              AM: {formatCurrency(shifts.morning.revenue)} · PM: {formatCurrency(shifts.afternoon.revenue + shifts.evening.revenue)}
            </span>
          </div>
          <div className="flex items-end gap-1 h-40">
            {today_hourly.map((h) => (
              <div key={h.hour} className="flex-1 flex flex-col items-center gap-1 group relative">
                <div className="absolute -top-7 opacity-0 group-hover:opacity-100 transition pointer-events-none whitespace-nowrap text-[10px] bg-zinc-900 text-white px-1.5 py-0.5 rounded z-10">
                  {h.hour}:00 · {h.orders} ord · {formatCurrency(Number(h.revenue))}
                </div>
                <div
                  className="w-full rounded-t bg-gradient-to-t from-brand-600 to-brand-400 min-h-[3px]"
                  style={{ height: `${(Number(h.revenue) / maxHourRev) * 100}%` }}
                />
                <span className="text-[9px] text-zinc-400">{h.hour % 3 === 0 ? `${h.hour}` : ''}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white dark:bg-zinc-900 rounded-2xl p-5 border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-between mb-3">
            <h4 className="font-semibold text-sm text-zinc-900 dark:text-white">Revenue vs Expenses (Last 14 Days)</h4>
            <div className="flex gap-3 text-[11px] text-zinc-400">
              <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-emerald-500" /> Revenue</span>
              <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-rose-500" /> Expenses</span>
            </div>
          </div>
          <div className="flex items-end gap-1.5 h-40">
            {recent14.map((d) => (
              <div key={d.date} className="flex-1 flex items-end justify-center gap-0.5 h-full group relative">
                <div className="absolute -top-8 opacity-0 group-hover:opacity-100 transition pointer-events-none whitespace-nowrap text-[10px] bg-zinc-900 text-white px-1.5 py-0.5 rounded z-10">
                  {d.date}: Rev {formatCurrency(Number(d.revenue))} / Exp {formatCurrency(Number(d.expenses))}
                </div>
                <div
                  className="w-1/2 rounded-t bg-emerald-500 min-h-[3px]"
                  style={{ height: `${(Number(d.revenue) / maxDailyVal) * 100}%` }}
                />
                <div
                  className="w-1/2 rounded-t bg-rose-500 min-h-[3px]"
                  style={{ height: `${(Number(d.expenses) / maxDailyVal) * 100}%` }}
                />
              </div>
            ))}
          </div>
        </div>
      </div>

      <section className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        <h4 className="mb-3 flex items-center gap-2 font-semibold">
          <Bot className="w-4 h-4 text-brand-500" /> {ta('ai_insights')}
        </h4>
        <form onSubmit={handleAskAi} className="flex flex-wrap gap-2">
          <select aria-label={ta('ai_insights')} value={focus}
            onChange={(e) => setFocus(e.target.value as InsightFocus)}
            className="rounded-lg border px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900">
            {insightFocuses.map((key) => <option key={key} value={key}>{ta(`ai_focus_${key}`)}</option>)}
          </select>
          <button type="submit" disabled={askingAi} className="rounded-lg bg-brand-600 px-3 py-2 text-white disabled:opacity-50">
            {ta(askingAi ? 'ai_loading' : 'ai_run')}
          </button>
        </form>
        {aiError && <p className="mt-3 text-red-600" role="alert">{aiError}</p>}
        {insight && (
          <div className="mt-4 space-y-2 text-sm" role="status">
            <p>{new Date(insight.starts_at).toLocaleDateString(undefined, { timeZone: 'Asia/Kolkata' })} – {new Date(insight.ends_at).toLocaleDateString(undefined, { timeZone: 'Asia/Kolkata' })}</p>
            {insight.insufficient ? <p>{ta('ai_insufficient')}</p> : (
              <>
                <p>{ta('ai_paid_orders')} {insight.orders}</p>
                {['overview', 'popular'].includes(insight.focus) && (
                  <ul>{insight.items.map((item) => <li key={item.name}>{item.name} · {item.quantity}</li>)}</ul>
                )}
                {['overview', 'peak'].includes(insight.focus) && (
                  <ul>{insight.hours.map((hour) => <li key={hour.hour}>{hour.hour}:00 IST · {hour.orders}</li>)}</ul>
                )}
                {insight.focus === 'trend' && (
                  <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {insight.series.map((day) => <li key={day.day}>{day.day} · {day.orders}</li>)}
                  </ol>
                )}
                {['overview', 'feedback'].includes(insight.focus) && (
                  <p>{ta('dashboard_feedback')} {insight.feedback.count} · {ta('dashboard_complaints')} {insight.feedback.complaints}
                    {' · '}{ta('feedback_severe')} {insight.feedback.severe}
                    {insight.feedback.average !== null && ` · ${insight.feedback.average}/5`}
                  </p>
                )}
                {insight.recommendation && <p className="font-medium">{ta(`ai_rec_${insight.recommendation}`)}</p>}
              </>
            )}
          </div>
        )}
      </section>

      {/* Expense Management (with Confirmation) & Audit Logs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-zinc-900 rounded-2xl p-5 border border-zinc-200 dark:border-zinc-800 space-y-3">
          <h4 className="font-semibold text-sm text-zinc-900 dark:text-white">Log Business Expense (Admin Confirmed)</h4>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              value={expTitle}
              onChange={(e) => setExpTitle(e.target.value)}
              placeholder="Title (e.g. Vegetables)"
              className="px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-xs text-zinc-900 dark:text-white focus:outline-none"
            />
            <select
              value={expCategory}
              onChange={(e) => setExpCategory(e.target.value as typeof expCategory)}
              className="px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-xs text-zinc-900 dark:text-white focus:outline-none"
            >
              <option value="ingredients">Ingredients</option>
              <option value="staff">Staff</option>
              <option value="utilities">Utilities</option>
              <option value="rent">Rent</option>
              <option value="marketing">Marketing</option>
              <option value="other">Other</option>
            </select>
            <input
              type="number"
              value={expAmount}
              onChange={(e) => setExpAmount(e.target.value)}
              placeholder="Amount (₹)"
              className="px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-xs text-zinc-900 dark:text-white focus:outline-none"
            />
          </div>
          {confirmingExp ? (
            <div className="flex items-center justify-between bg-amber-50 dark:bg-amber-950/30 p-2.5 rounded-lg">
              <span className="text-xs text-amber-700 dark:text-amber-300">
                Confirm logging {expTitle} ({formatCurrency(Number(expAmount || 0))})?
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmingExp(false)}
                  className="px-2.5 py-1 rounded bg-zinc-200 dark:bg-zinc-800 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleAddExpense()}
                  disabled={savingExp}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500 text-white text-xs font-semibold"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" /> Confirm
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingExp(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-brand-500 text-white text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" /> Add Expense
            </button>
          )}

          <div className="max-h-44 overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800">
            {expenses.map((ex) => (
              <div key={ex.id} className="py-2 flex items-center justify-between text-xs">
                <div>
                  <p className="font-medium text-zinc-900 dark:text-white">{ex.title}</p>
                  <p className="text-zinc-400 capitalize">{ex.category} · {ex.expense_date}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-rose-500">{formatCurrency(Number(ex.amount))}</span>
                  <button onClick={() => void handleDeleteExpense(ex.id)} className="text-zinc-400 hover:text-rose-500">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Admin Audit Logs */}
        <div className="bg-white dark:bg-zinc-900 rounded-2xl p-5 border border-zinc-200 dark:border-zinc-800">
          <h4 className="font-semibold text-sm text-zinc-900 dark:text-white flex items-center gap-2 mb-3">
            <FileText className="w-4 h-4 text-brand-500" /> Admin Security & AI Audit Log
          </h4>
          {audit_logs.length === 0 ? (
            <p className="text-xs text-zinc-400">No audit events recorded yet.</p>
          ) : (
            <div className="max-h-64 overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800">
              {audit_logs.map((log) => (
                <div key={log.id} className="py-2 flex items-center justify-between text-xs">
                  <div>
                    <p className="font-mono font-medium text-zinc-800 dark:text-zinc-200">{log.action}</p>
                    <p className="text-[11px] text-zinc-400 truncate max-w-xs">{JSON.stringify(log.details)}</p>
                  </div>
                  <span className="text-zinc-400 shrink-0">{timeAgo(log.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
