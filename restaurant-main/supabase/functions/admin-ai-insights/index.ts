import { adminSession } from '../_shared/adminSession.ts';
import { parseBody, paymentEndpoint, rawBody, RequestError } from '../_shared/razorpay.ts';

const recommendations = ['staff_peak', 'prep_popular', 'review_feedback', 'collect_more'] as const;
type Recommendation = typeof recommendations[number];

Deno.serve(paymentEndpoint(async (request) => {
  const client = await adminSession(request);
  const { days, focus } = parseBody(await rawBody(request));
  if (!Number.isSafeInteger(days) || days < 7 || days > 90
    || !['overview', 'popular', 'peak', 'trend', 'feedback'].includes(focus)) {
    throw new RequestError(400, 'Invalid analytics request');
  }
  const budget = await client.rpc('begin_admin_insight', { p_days: days });
  if (budget.error) throw new RequestError(budget.error.code === 'PT429' ? 429 : 503, 'Analytics request unavailable');
  const aggregate = await client.rpc('get_admin_insight_data', { p_days: days });
  if (aggregate.error || !aggregate.data) throw new RequestError(503, 'Analytics data unavailable');

  const { starts_at, ends_at, orders, items, hours, series, feedback } = aggregate.data;
  const snapshot = { focus, starts_at, ends_at, orders, items, hours, series, feedback };
  if (orders < 3 || (focus === 'feedback' && feedback.count === 0)) {
    return { ...snapshot, insufficient: true };
  }

  let recommendation: Recommendation = feedback.severe > 0 ? 'review_feedback'
    : focus === 'popular' ? 'prep_popular' : hours.length ? 'staff_peak' : 'collect_more';
  let source = 'database';
  const geminiKey = Deno.env.get('GEMINI_API_KEY')?.trim();
  if (geminiKey) {
    try {
      // Send classifications and counts, without admin-entered text, dish names or review text.
      const signals = { focus, orderCount: orders, busiestHour: hours[0], daysWithOrders: series.length,
        topItemQuantities: items.map((item: { quantity: number }) => item.quantity), feedback };
      const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: 'Select one recommendation code from ' + recommendations.join(', ')
            + ' using the restaurant metrics. Return only the code. Metrics: ' + JSON.stringify(signals) }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 512 },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (response.ok) {
        const result = await response.json();
        const candidate = result.candidates?.[0]?.content?.parts?.at(-1)?.text?.trim();
        if (recommendations.includes(candidate)) {
          recommendation = candidate;
          source = 'gemini';
        }
      } else {
        const errText = await response.text();
        console.error('admin-ai-insights Gemini API error:', response.status, errText);
      }
    } catch (err) {
      // The database recommendation remains available when the AI provider fails.
      console.error('admin-ai-insights Gemini request failed:', err);
    }
  }

  await client.rpc('record_admin_recommendation', { p_recommendation: recommendation });
  return { ...snapshot, recommendation, source, insufficient: false };
}));
