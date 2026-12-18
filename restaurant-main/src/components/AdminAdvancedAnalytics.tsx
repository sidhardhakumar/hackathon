import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { formatCurrency } from '@/lib/format';
import { useToast } from '@/context/ToastContext';
import {
  TrendingUp, Users, Calendar, Download, Bot, Volume2, Square,
  Sparkles, RefreshCw, CheckCircle2, Clock, XCircle,
} from 'lucide-react';

interface AdvancedAnalyticsData {
  total_bookings: number;
  approved_bookings: number;
  pending_bookings: number;
  rejected_bookings: number;
  prev_bookings: number;
  total_revenue: number;
  prev_revenue: number;
  paid_orders: number;
  pending_payments: number;
  failed_payments: number;
  unique_customers: number;
  occupied_seats: number;
  available_tables: number;
  trends: { day: string; revenue: number; orders: number }[];
  peak_hours: { hour: number; orders: number; revenue: number }[];
  table_stats: { table_id: number; total_seats: number; bookings: number; cancellations: number }[];
}

interface DailyAiReport {
  id: string;
  report_date: string;
  summary_text: string;
  voice_script: string;
  metrics: Record<string, unknown>;
  created_at: string;
}

function pctGrowth(curr: number, prev: number): string {
  if (prev === 0) return curr > 0 ? '+100%' : '0%';
  const pct = ((curr - prev) / prev) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

interface ParsedChart {
  title?: string;
  data: { label: string; value: number }[];
}

function parseChartBlock(text: string): { cleanText: string; chart: ParsedChart | null } {
  const match = text.match(/```chart\s*([\s\S]*?)```/);
  if (!match) return { cleanText: text, chart: null };
  try {
    const parsed = JSON.parse(match[1].trim()) as ParsedChart;
    if (!Array.isArray(parsed?.data) || parsed.data.length === 0) {
      return { cleanText: text, chart: null };
    }
    const cleanText = text.replace(match[0], '').trim();
    return { cleanText, chart: parsed };
  } catch {
    return { cleanText: text, chart: null };
  }
}

export default function AdminAdvancedAnalytics() {
  const { notify } = useToast();
  const [range, setRange] = useState<'day' | 'week' | 'month' | 'year'>('month');
  const [tableFilter, setTableFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [data, setData] = useState<AdvancedAnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);

  // Gemini AI Assistant state
  const [question, setQuestion] = useState('');
  const [aiAnswer, setAiAnswer] = useState('');
  const [askingAi, setAskingAi] = useState(false);
  const [suggestionsFeed, setSuggestionsFeed] = useState('');
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);

  // Daily Reports & Voice Briefing state
  const [reports, setReports] = useState<DailyAiReport[]>([]);
  const [generatingReport, setGeneratingReport] = useState(false);
  const [speaking, setSpeaking] = useState(false);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const { data: res, error } = await supabase.rpc('get_advanced_analytics', {
        p_range: range,
        p_table_id: tableFilter ? Number(tableFilter) : null,
        p_booking_status: statusFilter || null,
      });
      if (!error && res) {
        setData(res as AdvancedAnalyticsData);
      }
    } finally {
      setLoading(false);
    }
  }, [range, tableFilter, statusFilter]);

  const loadReports = useCallback(async () => {
    const { data: repData, error } = await supabase.rpc('get_daily_ai_reports');
    if (!error && Array.isArray(repData)) {
      setReports(repData as DailyAiReport[]);
    }
  }, []);

  useEffect(() => {
    void loadAnalytics();
    void loadReports();

    const channel = supabase
      .channel('advanced-analytics-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => void loadAnalytics())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'checkins' }, () => void loadAnalytics())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tables' }, () => void loadAnalytics())
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [loadAnalytics, loadReports]);

  const handleAskGemini = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim()) return;
    setAskingAi(true);
    setAiAnswer('');
    try {
      const { data: fnData, error } = await supabase.functions.invoke('gemini-assistant', {
        body: { question: question.trim(), range },
      });
      if (error || fnData?.error) {
        let serverError: string | undefined = fnData?.error;
        if (!serverError && error) {
          try {
            const ctxJson = await (error as { context?: { json?: () => Promise<{ error?: string }> } }).context?.json?.();
            serverError = ctxJson?.error;
          } catch {
            // ignore non-JSON error body
          }
        }
        const errMsg = serverError || error?.message || 'Gemini AI request failed. Check GEMINI_API_KEY in Supabase Secrets.';
        console.error('gemini-assistant failed:', { error, fnData, serverError });
        notify(errMsg, 'error');
        setAiAnswer(`Error: ${errMsg}`);
        return;
      }
      setAiAnswer(fnData?.answer || 'No response.');
    } catch (err) {
      console.error('gemini-assistant request error:', err);
      const errMsg = err instanceof Error && err.message ? err.message : 'Could not reach Gemini AI service.';
      notify(errMsg, 'error');
      setAiAnswer(`Error: ${errMsg}`);
    } finally {
      setAskingAi(false);
    }
  };

  const handleRefreshSuggestions = async () => {
    setLoadingSuggestions(true);
    try {
      const { data: fnData, error } = await supabase.functions.invoke('gemini-assistant', {
        body: {
          question:
            'Provide a structured analysis of: 1) Key Issues Detected (Customer Feedback vs Chef Problems), 2) Potential Risks, and 3) Recommended Approach & Actionable Suggestions.',
          range,
          days,
        },
      });
      if (error || fnData?.error) {
        const errMsg = fnData?.error || error?.message || 'Could not load AI suggestions.';
        notify(errMsg, 'error');
        setSuggestionsFeed(`Error: ${errMsg}`);
        return;
      }
      setSuggestionsFeed(fnData?.answer || 'No suggestions available yet.');
    } catch (err) {
      const errMsg = err instanceof Error && err.message ? err.message : 'Could not reach Gemini AI service.';
      notify(errMsg, 'error');
      setSuggestionsFeed(`Error: ${errMsg}`);
    } finally {
      setLoadingSuggestions(false);
    }
  };

  const handleGenerateDailyReport = async () => {
    setGeneratingReport(true);
    try {
      const { data: fnData, error } = await supabase.functions.invoke('daily-ai-report', {
        body: { force: true },
      });
      if (error || fnData?.error) {
        let errMsg = fnData?.error || '';
        if (!errMsg && error) {
          try {
            const ctx = (error as { context?: { json?: () => Promise<{ error?: string }> } }).context;
            const body = ctx?.json ? await ctx.json() : null;
            errMsg = body?.error || error.message || '';
          } catch {
            errMsg = error.message || '';
          }
        }
        console.error('daily-ai-report failed:', { error, fnData, errMsg });
        notify(errMsg || 'Failed to generate daily report.', 'error');
        return;
      }
      notify('Daily 8:00 PM IST AI briefing is ready!', 'success');
      await loadReports();
    } finally {
      setGeneratingReport(false);
    }
  };

  const toggleVoiceBriefing = (script: string) => {
    if (!('speechSynthesis' in window)) {
      notify('Text-to-speech is not supported in this browser.', 'error');
      return;
    }
    if (speaking) {
      window.speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(script);
    utterance.rate = 1;
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(utterance);
  };

  const latestReport = reports[0] ?? null;
  const totalPayments = (data?.paid_orders ?? 0) + (data?.pending_payments ?? 0) + (data?.failed_payments ?? 0);
  const paidPct = totalPayments > 0 ? Math.round(((data?.paid_orders ?? 0) / totalPayments) * 100) : 0;

  return (
    <div className="space-y-6">
      {/* Filters & PDF Export */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-zinc-900 p-4 rounded-2xl border border-zinc-200 dark:border-zinc-800">
        <div className="flex flex-wrap items-center gap-2">
          {(['day', 'week', 'month', 'year'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize transition ${
                range === r
                  ? 'bg-brand-500 text-white'
                  : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
              }`}
            >
              {r}
            </button>
          ))}
          <select
            value={tableFilter}
            onChange={(e) => setTableFilter(e.target.value)}
            className="text-xs rounded-lg bg-zinc-100 dark:bg-zinc-800 px-3 py-1.5 text-zinc-700 dark:text-zinc-200"
          >
            <option value="">All Tables</option>
            {(data?.table_stats ?? []).map((t) => (
              <option key={t.table_id} value={t.table_id}>Table {t.table_id}</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="text-xs rounded-lg bg-zinc-100 dark:bg-zinc-800 px-3 py-1.5 text-zinc-700 dark:text-zinc-200"
          >
            <option value="">All Statuses</option>
            <option value="pending">Pending</option>
            <option value="confirmed">Confirmed</option>
            <option value="rejected">Rejected</option>
          </select>
        </div>

        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-semibold"
        >
          <Download className="w-4 h-4" /> Export PDF
        </button>
      </div>

      {/* KPI Cards */}
      {loading && !data ? (
        <div className="py-12 text-center text-sm text-zinc-500">Loading live analytics...</div>
      ) : data && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center justify-between text-xs text-zinc-500 mb-2">
                <span>Total Revenue</span>
                <span className="text-emerald-600 font-semibold">{pctGrowth(data.total_revenue, data.prev_revenue)}</span>
              </div>
              <p className="text-2xl font-bold text-zinc-900 dark:text-white">{formatCurrency(data.total_revenue)}</p>
            </div>

            <div className="bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center justify-between text-xs text-zinc-500 mb-2">
                <span>Total Bookings</span>
                <span className="text-emerald-600 font-semibold">{pctGrowth(data.total_bookings, data.prev_bookings)}</span>
              </div>
              <p className="text-2xl font-bold text-zinc-900 dark:text-white">{data.total_bookings}</p>
            </div>

            <div className="bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center justify-between text-xs text-zinc-500 mb-2">
                <span>Unique Customers</span>
                <Users className="w-4 h-4 text-brand-500" />
              </div>
              <p className="text-2xl font-bold text-zinc-900 dark:text-white">{data.unique_customers}</p>
            </div>

            <div className="bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center justify-between text-xs text-zinc-500 mb-2">
                <span>Live Occupancy</span>
                <Calendar className="w-4 h-4 text-sky-500" />
              </div>
              <p className="text-2xl font-bold text-zinc-900 dark:text-white">
                {data.occupied_seats} seats · {data.available_tables} tables free
              </p>
            </div>
          </div>

          {/* Payment & Peak Hours */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800">
              <h3 className="font-semibold text-zinc-900 dark:text-white mb-4">Payment &amp; Booking Breakdown</h3>
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 mx-auto mb-1" />
                  <p className="text-lg font-bold text-emerald-700 dark:text-emerald-300">{data.paid_orders}</p>
                  <p className="text-xs text-zinc-500">Paid ({paidPct}%)</p>
                </div>
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30">
                  <Clock className="w-5 h-5 text-amber-600 mx-auto mb-1" />
                  <p className="text-lg font-bold text-amber-700 dark:text-amber-300">{data.pending_payments}</p>
                  <p className="text-xs text-zinc-500">Pending</p>
                </div>
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30">
                  <XCircle className="w-5 h-5 text-rose-600 mx-auto mb-1" />
                  <p className="text-lg font-bold text-rose-700 dark:text-rose-300">{data.failed_payments}</p>
                  <p className="text-xs text-zinc-500">Failed</p>
                </div>
              </div>
            </div>

            <div className="bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800">
              <h3 className="font-semibold text-zinc-900 dark:text-white mb-4 flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-brand-500" /> Peak Hours (IST)
              </h3>
              <div className="flex items-end gap-1.5 h-28">
                {(data.peak_hours ?? []).slice(0, 12).map((h) => {
                  const maxOrders = Math.max(1, ...(data.peak_hours ?? []).map((x) => x.orders));
                  const heightPct = Math.max(10, Math.round((h.orders / maxOrders) * 100));
                  return (
                    <div key={h.hour} className="flex-1 flex flex-col items-center gap-1">
                      <div
                        title={`${h.hour}:00 — ${h.orders} orders (${formatCurrency(h.revenue)})`}
                        className="w-full rounded-t bg-brand-500/80 hover:bg-brand-500 transition-all"
                        style={{ height: `${heightPct}%` }}
                      />
                      <span className="text-[10px] text-zinc-500">{h.hour}h</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Real Gemini AI Assistant */}
      <div className="w-full max-w-full min-w-0 overflow-hidden bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 space-y-4">
        <div className="flex items-center gap-2">
          <Bot className="w-5 h-5 text-brand-500 shrink-0" />
          <h3 className="font-semibold text-zinc-900 dark:text-white">Gemini AI Business Assistant</h3>
        </div>
        <form onSubmit={handleAskGemini} className="flex flex-col sm:flex-row gap-2 w-full min-w-0">
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about revenue trends, peak hours, cancellations, or improvement plans..."
            className="w-full min-w-0 flex-1 px-3.5 py-2.5 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-white focus:outline-none"
          />
          <button
            type="submit"
            disabled={askingAi || !question.trim()}
            className="shrink-0 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-brand-500 text-white text-sm font-semibold disabled:opacity-50"
          >
            <Sparkles className="w-4 h-4" /> {askingAi ? 'Analyzing...' : 'Ask Gemini'}
          </button>
        </form>
        {aiAnswer && (() => {
          const { cleanText, chart } = parseChartBlock(aiAnswer);
          const maxVal = chart ? Math.max(...chart.data.map((d) => Number(d.value) || 0), 1) : 1;
          return (
            <div className="max-h-[500px] overflow-y-auto overflow-x-auto break-words p-4 rounded-xl bg-zinc-50 dark:bg-zinc-800/60 text-sm text-zinc-800 dark:text-zinc-200 space-y-4">
              {cleanText && <div className="whitespace-pre-wrap">{cleanText}</div>}
              {chart && (
                <div className="w-full min-w-0 overflow-hidden rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 p-3.5 space-y-2.5">
                  {chart.title && (
                    <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-200 truncate">{chart.title}</p>
                  )}
                  <div className="space-y-2">
                    {chart.data.map((item, idx) => {
                      const val = Number(item.value) || 0;
                      const pct = Math.max(2, Math.min(100, Math.round((val / maxVal) * 100)));
                      return (
                        <div key={`${item.label}-${idx}`} className="space-y-1 min-w-0">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate text-zinc-600 dark:text-zinc-300">{item.label}</span>
                            <span className="font-mono font-semibold text-zinc-900 dark:text-white shrink-0">{val.toLocaleString()}</span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-brand-500 to-amber-500 transition-all duration-300"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {/* AI Suggestions Feed */}
      <div className="w-full max-w-full min-w-0 overflow-hidden bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-5 h-5 text-brand-500 shrink-0" />
            <h3 className="font-semibold text-zinc-900 dark:text-white truncate">AI Suggestions Feed</h3>
          </div>
          <button
            type="button"
            disabled={loadingSuggestions}
            onClick={handleRefreshSuggestions}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-xs font-semibold disabled:opacity-50 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSuggestions ? 'animate-spin' : ''}`} />
            {loadingSuggestions ? 'Analyzing...' : 'Refresh Insights'}
          </button>
        </div>
        {suggestionsFeed ? (
          <div className="max-h-[400px] overflow-y-auto overflow-x-auto break-words p-4 rounded-xl bg-zinc-50 dark:bg-zinc-800/60 text-sm text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap">
            {suggestionsFeed}
          </div>
        ) : (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Click &quot;Refresh Insights&quot; to analyze recent customer feedback, chef requests, potential risks, and recommended actions.
          </p>
        )}
      </div>

      {/* Automated Daily 8:00 PM IST Report & Voice Briefing */}
      <div className="bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold text-zinc-900 dark:text-white">Daily 8:00 PM IST Report &amp; Voice Briefing</h3>
            <p className="text-xs text-zinc-500">Automated summary of the previous day&apos;s verified performance</p>
          </div>
          <div className="flex items-center gap-2">
            {latestReport && (
              <button
                type="button"
                onClick={() => toggleVoiceBriefing(latestReport.voice_script)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-500 text-white text-xs font-semibold"
              >
                {speaking ? <Square className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                {speaking ? 'Stop Briefing' : 'Play Voice Briefing'}
              </button>
            )}
            <button
              type="button"
              disabled={generatingReport}
              onClick={handleGenerateDailyReport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${generatingReport ? 'animate-spin' : ''}`} />
              Send WhatsApp Report + Voice Now
            </button>
            <button
              type="button"
              disabled={generatingReport}
              onClick={handleGenerateDailyReport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 text-xs font-semibold disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${generatingReport ? 'animate-spin' : ''}`} />
              Generate Now
            </button>
          </div>
        </div>

        {latestReport ? (
          <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-800/60 space-y-2">
            <p className="text-xs font-semibold text-brand-500">Report Date (IST): {latestReport.report_date}</p>
            <div className="text-sm text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap">
              {latestReport.summary_text}
            </div>
          </div>
        ) : (
          <p className="text-sm text-zinc-500">No daily reports generated yet. Click &ldquo;Generate Now&rdquo; or wait for the 8:00 PM IST schedule.</p>
        )}
      </div>
    </div>
  );
}
