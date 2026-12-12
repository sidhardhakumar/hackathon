import { formatCurrency } from '@/lib/format';

export interface HourlyPoint {
  hour: number;
  orders: number;
  revenue: number;
}

export interface DailyPoint {
  date: string;
  orders: number;
  cancelled: number;
  revenue: number;
  expenses: number;
  profit: number;
}

export interface DishStat {
  name: string;
  qty: number;
  revenue: number;
}

export interface ExpenseRecord {
  id: string;
  title: string;
  category: string;
  amount: number;
  expense_date: string;
  notes: string;
  created_at: string;
}

export interface AuditLogRecord {
  id: string;
  action: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface AiAnalyticsData {
  whatsapp_number: string;
  summary: {
    today_revenue: number;
    today_orders: number;
    today_expenses: number;
    period_revenue: number;
    period_orders: number;
    period_expenses: number;
    pending_orders: number;
    available_menu_count: number;
  };
  today_hourly: HourlyPoint[];
  daily_series: DailyPoint[];
  top_dishes: DishStat[];
  expenses: ExpenseRecord[];
  audit_logs: AuditLogRecord[];
}

export interface ForecastPoint {
  dayLabel: string;
  predictedRevenue: number;
  predictedOrders: number;
}

export function getShiftBreakdown(hourly: HourlyPoint[]) {
  const sum = (from: number, to: number) =>
    hourly
      .filter((h) => h.hour >= from && h.hour < to)
      .reduce(
        (acc, h) => ({ orders: acc.orders + h.orders, revenue: acc.revenue + Number(h.revenue) }),
        { orders: 0, revenue: 0 }
      );

  return {
    morning: sum(6, 12),
    afternoon: sum(12, 17),
    evening: sum(17, 24),
  };
}

/** Least-squares linear regression forecast over actual daily records. */
export function forecastNext7Days(daily: DailyPoint[]): {
  points: ForecastPoint[];
  trendPct: number;
} {
  const n = daily.length;
  if (n === 0) return { points: [], trendPct: 0 };

  const last7Rev = daily.slice(-7).reduce((s, d) => s + Number(d.revenue), 0);
  const prev7Rev = daily.slice(-14, -7).reduce((s, d) => s + Number(d.revenue), 0);
  const trendPct = prev7Rev > 0 ? Math.round(((last7Rev - prev7Rev) / prev7Rev) * 100) : 0;

  const regress = (values: number[]) => {
    const len = values.length;
    if (len < 2) return () => values[0] ?? 0;
    let sumX = 0;
    let sumY = 0;
    let sumXY = 0;
    let sumXX = 0;
    for (let i = 0; i < len; i++) {
      sumX += i;
      sumY += values[i];
      sumXY += i * values[i];
      sumXX += i * i;
    }
    const denom = len * sumXX - sumX * sumX;
    const slope = denom !== 0 ? (len * sumXY - sumX * sumY) / denom : 0;
    const intercept = (sumY - slope * sumX) / len;
    return (x: number) => Math.max(0, intercept + slope * x);
  };

  const revFn = regress(daily.map((d) => Number(d.revenue)));
  const ordFn = regress(daily.map((d) => Number(d.orders)));

  const points: ForecastPoint[] = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() + i + 1);
    return {
      dayLabel: d.toLocaleDateString('en', { weekday: 'short', day: 'numeric' }),
      predictedRevenue: Math.round(revFn(n + i)),
      predictedOrders: Math.round(ordFn(n + i)),
    };
  });

  return { points, trendPct };
}

export function generateAiInsights(data: AiAnalyticsData): string[] {
  const insights: string[] = [];
  const { summary, today_hourly, daily_series, top_dishes } = data;
  const todayProfit = Number(summary.today_revenue) - Number(summary.today_expenses);
  const periodProfit = Number(summary.period_revenue) - Number(summary.period_expenses);
  const shifts = getShiftBreakdown(today_hourly);

  if (summary.today_orders > 0) {
    insights.push(
      `Today's net ${todayProfit >= 0 ? 'profit' : 'loss'} is ${formatCurrency(Math.abs(todayProfit))} (${summary.today_orders} orders, ${formatCurrency(Number(summary.today_revenue))} revenue, ${formatCurrency(Number(summary.today_expenses))} expenses).`
    );
  } else {
    insights.push('No orders recorded yet today. Monitor morning check-ins to kick off daily tracking.');
  }

  const bestShift = [
    { name: 'Morning (6 AM–12 PM)', ...shifts.morning },
    { name: 'Afternoon (12 PM–5 PM)', ...shifts.afternoon },
    { name: 'Evening (5 PM–11 PM)', ...shifts.evening },
  ].sort((a, b) => b.revenue - a.revenue)[0];

  if (bestShift && bestShift.revenue > 0) {
    insights.push(
      `Strongest shift today: ${bestShift.name} with ${formatCurrency(bestShift.revenue)} across ${bestShift.orders} orders — align prep staff accordingly.`
    );
  }

  if (top_dishes.length > 0) {
    const top = top_dishes[0];
    insights.push(
      `Top performer: "${top.name}" (${top.qty} sold, ${formatCurrency(Number(top.revenue))}). Consider pairing it with high-margin beverages as a combo.`
    );
  }

  if (Number(summary.period_revenue) > 0) {
    const expenseRatio = Math.round((Number(summary.period_expenses) / Number(summary.period_revenue)) * 100);
    if (expenseRatio > 60) {
      insights.push(
        `Margin alert: Expenses are ${expenseRatio}% of period revenue (net ${formatCurrency(periodProfit)}). Review ingredient/overhead costs.`
      );
    } else {
      insights.push(
        `Healthy cost control: Expenses are ${expenseRatio}% of period revenue, yielding ${formatCurrency(periodProfit)} net profit.`
      );
    }
  }

  const { trendPct } = forecastNext7Days(daily_series);
  if (trendPct !== 0) {
    insights.push(
      `7-day revenue trend is ${trendPct > 0 ? `up +${trendPct}%` : `down ${trendPct}%`} compared to the prior 7 days.`
    );
  }

  return insights;
}

export function downloadGraphicalSvgReport(data: AiAnalyticsData): void {
  const shifts = getShiftBreakdown(data.today_hourly);
  const maxVal = Math.max(shifts.morning.revenue, shifts.afternoon.revenue, shifts.evening.revenue, 1);
  const todayProfit = Number(data.summary.today_revenue) - Number(data.summary.today_expenses);
  const bars = [
    { label: 'Morning (6a-12p)', val: shifts.morning.revenue, x: 60 },
    { label: 'Afternoon (12p-5p)', val: shifts.afternoon.revenue, x: 240 },
    { label: 'Evening (5p-11p)', val: shifts.evening.revenue, x: 420 },
  ];

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <rect width="640" height="360" rx="16" fill="#09090b"/>
  <text x="32" y="42" fill="#ffffff" font-family="sans-serif" font-size="20" font-weight="bold">Daily Sales &amp; P&amp;L Report (${new Date().toLocaleDateString('en-IN')})</text>
  <text x="32" y="70" fill="#a1a1aa" font-family="sans-serif" font-size="13">Revenue: ${formatCurrency(Number(data.summary.today_revenue))} | Expenses: ${formatCurrency(Number(data.summary.today_expenses))} | Net: ${formatCurrency(todayProfit)}</text>
  ${bars.map((b) => {
    const h = Math.max(6, Math.round((b.val / maxVal) * 160));
    const y = 270 - h;
    return `<rect x="${b.x}" y="${y}" width="110" height="${h}" rx="8" fill="#f97316"/>
    <text x="${b.x + 55}" y="${y - 8}" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="12">${formatCurrency(b.val)}</text>
    <text x="${b.x + 55}" y="295" text-anchor="middle" fill="#a1a1aa" font-family="sans-serif" font-size="12">${b.label}</text>`;
  }).join('\n  ')}
</svg>`;

  const blob = new Blob([svg], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `daily-sales-report-${new Date().toISOString().slice(0, 10)}.svg`;
  a.click();
  URL.revokeObjectURL(url);
}
