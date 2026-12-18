import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function getTodayISTDate(): string {
  const now = new Date();
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const cronSecret = Deno.env.get('CRON_SECRET');
    const reqCronSecret = req.headers.get('x-cron-secret');
    const authHeader = req.headers.get('Authorization') ?? '';

    if (!cronSecret || reqCronSecret !== cronSecret) {
      const userClient = createClient(
        Deno.env.get('SUPABASE_URL') ?? '',
        Deno.env.get('SUPABASE_ANON_KEY') ?? '',
        { global: { headers: { Authorization: authHeader } } }
      );
      const { data: { user } } = await userClient.auth.getUser();
      if (!user) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: isAdmin } = await userClient.rpc('is_admin');
      if (!isAdmin) {
        return new Response(JSON.stringify({ error: 'Forbidden' }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }

    const geminiKey = Deno.env.get('GEMINI_API_KEY')?.trim();
    if (!geminiKey) {
      return new Response(JSON.stringify({ error: 'GEMINI_API_KEY not configured' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const body = await req.json().catch(() => ({})) as { force?: boolean };
    const forceSend = Boolean(body?.force);

    const reportDate = getTodayISTDate();

    // Prevent duplicate daily reports unless force=true (e.g. Test Send)
    const { data: existing } = await supabase
      .from('daily_ai_reports')
      .select('*')
      .eq('report_date', reportDate)
      .maybeSingle();

    let inserted = existing;

    if (!inserted || forceSend) {
      // Fetch today's IST data from 12:00 AM IST up to now()
      const dayStart = `${reportDate}T00:00:00+05:30`;
      const dayEnd = new Date().toISOString();

      const [ordersRes, checkinsRes, feedbackRes, chefReqRes] = await Promise.all([
        supabase
          .from('orders')
          .select('id, grand_total, subtotal, payment_status, status')
          .gte('created_at', dayStart)
          .lte('created_at', dayEnd),
        supabase
          .from('checkins')
          .select('payment_status, booking_status, mobile, selected_seats')
          .gte('created_at', dayStart)
          .lte('created_at', dayEnd),
        supabase
          .from('customer_feedback')
          .select('rating, comment, created_at')
          .gte('created_at', dayStart)
          .order('created_at', { ascending: false })
          .limit(20),
        supabase
          .from('chef_requests')
          .select('chef_email, message, status, created_at')
          .or(`status.eq.open,created_at.gte.${dayStart}`)
          .order('created_at', { ascending: false })
          .limit(20),
      ]);

      const orders = ordersRes.data ?? [];
      const checkins = checkinsRes.data ?? [];
      const feedbacks = feedbackRes.data ?? [];
      const chefRequests = chefReqRes.data ?? [];
      const orderIds = orders.map((o) => o.id);

      let topItems: { name: string; qty: number; revenue: number }[] = [];
      let lowItems: { name: string; qty: number; revenue: number }[] = [];
      if (orderIds.length > 0) {
        const { data: itemsData } = await supabase
          .from('order_items')
          .select('name, quantity, price')
          .in('order_id', orderIds);
        const itemMap = new Map<string, { qty: number; revenue: number }>();
        for (const it of itemsData ?? []) {
          const prev = itemMap.get(it.name) ?? { qty: 0, revenue: 0 };
          itemMap.set(it.name, {
            qty: prev.qty + Number(it.quantity || 0),
            revenue: prev.revenue + Number(it.price || 0) * Number(it.quantity || 0),
          });
        }
        const sorted = Array.from(itemMap.entries())
          .map(([name, v]) => ({ name, ...v }))
          .sort((a, b) => b.revenue - a.revenue);
        topItems = sorted.slice(0, 3);
        lowItems = sorted.slice(-3).reverse();
      }

      const totalSales = orders
        .filter((o) => o.status !== 'cancelled')
        .reduce((s, o) => s + Number(o.grand_total || 0), 0);
      const paidRevenue = orders
        .filter((o) => o.payment_status === 'paid')
        .reduce((s, o) => s + Number(o.grand_total || 0), 0);
      // Estimated COGS ~35% of sales for P&L%
      const estimatedCost = totalSales * 0.35;
      const estimatedProfit = totalSales - estimatedCost;
      const profitMarginPct = totalSales > 0 ? Number(((estimatedProfit / totalSales) * 100).toFixed(1)) : 0;

      const metrics = {
        report_date: reportDate,
        total_sales: totalSales,
        paid_revenue: paidRevenue,
        total_orders: orders.length,
        paid_orders: orders.filter((o) => o.payment_status === 'paid').length,
        estimated_profit: Number(estimatedProfit.toFixed(2)),
        profit_loss_pct: profitMarginPct,
        top_performing_items: topItems,
        low_performing_items: lowItems,
        total_bookings: checkins.length,
        approved_bookings: checkins.filter((c) => c.payment_status === 'approved').length,
        pending_bookings: checkins.filter((c) => c.payment_status === 'pending').length,
        rejected_bookings: checkins.filter((c) => c.payment_status === 'rejected').length,
        unique_customers: new Set(checkins.map((c) => c.mobile)).size,
        customer_feedback_count: feedbacks.length,
        customer_feedback_samples: feedbacks.slice(0, 10),
        open_chef_requests_count: chefRequests.filter((r) => r.status === 'open').length,
        chef_requests: chefRequests.slice(0, 10),
      };

      const prompt = `Generate a daily 8:00 PM IST executive summary and a natural spoken voice briefing script in clear English for Unitech Restaurant for ${reportDate} using ONLY these verified metrics (format all currency strictly in Indian Rupees ₹ / INR, never $, and never use Japanese or non-English greetings):
${JSON.stringify(metrics, null, 2)}

Return valid JSON with two keys:
- "summary_text": concise WhatsApp-friendly markdown report including today's total sales, order count, profit & loss %, top/low-performing items, Customer Feedback issues, Chef Problems/Requests, upcoming risks, and 3 actionable profitability/operations tips.
- "voice_script": natural, friendly 30-second spoken briefing script covering sales, orders, P&L %, top dish, key customer feedback or chef issues/risks, and 1 top actionable suggestion.`;

      const geminiRes = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json' },
          }),
        }
      );

      if (!geminiRes.ok) {
        const errText = await geminiRes.text();
        console.error('daily-ai-report Gemini API error:', geminiRes.status, errText);
        return new Response(JSON.stringify({ error: `Gemini API error (${geminiRes.status}): ${errText}` }), {
          status: 502,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const geminiJson = await geminiRes.json();
      const rawText = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
      const parsed = JSON.parse(rawText) as { summary_text?: string; voice_script?: string };

      const { data: upserted, error: upsertError } = await supabase
        .from('daily_ai_reports')
        .upsert(
          {
            report_date: reportDate,
            summary_text: parsed.summary_text ?? 'Daily report generated.',
            voice_script: parsed.voice_script ?? 'Good morning. Your daily restaurant briefing is ready.',
            metrics,
          },
          { onConflict: 'report_date' }
        )
        .select()
        .single();

      if (upsertError) throw upsertError;
      inserted = upserted;
    }

    // Send via Twilio WhatsApp Sandbox (if configured) or Meta WhatsApp Cloud API
    const twilioSid = Deno.env.get('TWILIO_ACCOUNT_SID')?.trim();
    const twilioToken = Deno.env.get('TWILIO_AUTH_TOKEN')?.trim();
    const rawTwilioFrom = (Deno.env.get('TWILIO_WHATSAPP_FROM') || '+14155238886').trim();
    const twilioFrom = rawTwilioFrom.startsWith('whatsapp:')
      ? rawTwilioFrom
      : `whatsapp:+${rawTwilioFrom.replace(/^\+/, '')}`;
    const waToken = Deno.env.get('WHATSAPP_ACCESS_TOKEN')?.trim();
    const waPhoneId = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID')?.trim();
    const rawRecipient = (Deno.env.get('WHATSAPP_ADMIN_PHONE') || '+918143108469').trim();
    const normalizedDigits = rawRecipient.replace(/^whatsapp:/, '').replace(/^\+/, '').replace(/\s+/g, '');
    const waRecipient = normalizedDigits.length === 10 ? `91${normalizedDigits}` : normalizedDigits;

    const sendTwilioWhatsApp = async (bodyText: string, messageType: 'text' | 'audio') => {
      const to = `whatsapp:+${waRecipient}`;
      const form = new URLSearchParams({ From: twilioFrom, To: to, Body: bodyText });
      const auth = btoa(`${twilioSid}:${twilioToken}`);
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const json = await res.json();
      if (!res.ok) {
        console.error(`daily-ai-report Twilio ${messageType} error:`, res.status, JSON.stringify(json));
      }
      await supabase.from('whatsapp_delivery_logs').upsert(
        {
          report_date: reportDate,
          recipient: to,
          message_type: messageType,
          status: res.ok && json?.sid ? 'sent' : 'failed',
          attempts: 1,
          whatsapp_message_id: json?.sid ?? null,
          error_message: res.ok ? null : JSON.stringify(json),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'report_date,recipient,message_type' }
      );
      return { ok: res.ok, sid: json?.sid ?? null, error: res.ok ? null : json };
    };

    const sendWithRetry = async (
      messageType: 'text' | 'document' | 'audio',
      payload: Record<string, unknown>
    ) => {
      const { data: existingLog } = await supabase
        .from('whatsapp_delivery_logs')
        .select('status')
        .eq('report_date', reportDate)
        .eq('recipient', waRecipient)
        .eq('message_type', messageType)
        .maybeSingle();

      if (existingLog?.status === 'sent') return;

      let lastErr = '';
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await fetch(`https://graph.facebook.com/v21.0/${waPhoneId}/messages`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${waToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ messaging_product: 'whatsapp', to: waRecipient, ...payload }),
          });
          const body = await res.json();
          if (res.ok && body?.messages?.[0]?.id) {
            await supabase.from('whatsapp_delivery_logs').upsert(
              {
                report_date: reportDate,
                recipient: waRecipient,
                message_type: messageType,
                status: 'sent',
                attempts: attempt,
                whatsapp_message_id: body.messages[0].id,
                error_message: null,
                updated_at: new Date().toISOString(),
              },
              { onConflict: 'report_date,recipient,message_type' }
            );
            return;
          }
          lastErr = JSON.stringify(body);
        } catch (e) {
          lastErr = (e as Error).message;
        }
        await new Promise((r) => setTimeout(r, attempt * 1000));
      }

      await supabase.from('whatsapp_delivery_logs').upsert(
        {
          report_date: reportDate,
          recipient: waRecipient,
          message_type: messageType,
          status: 'failed',
          attempts: 3,
          error_message: lastErr,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'report_date,recipient,message_type' }
      );
    };

    let whatsappResult: Record<string, unknown> | null = null;
    if (twilioSid && twilioToken) {
      const textRes = await sendTwilioWhatsApp(
        `📊 *Unitech Restaurant Daily Report (${reportDate})*\n\n${inserted.summary_text}`,
        'text'
      );
      const voiceRes = await sendTwilioWhatsApp(
        `🎙️ *Unitech Restaurant Voice Briefing (${reportDate})*\n\n${inserted.voice_script}`,
        'audio'
      );
      whatsappResult = { provider: 'twilio', text: textRes, voice: voiceRes };
    } else if (waToken && waPhoneId) {
      await sendWithRetry('text', {
        type: 'text',
        text: { body: `📊 *Unitech Restaurant Daily Report (${reportDate})*\n\n${inserted.summary_text}` },
      });
      whatsappResult = { provider: 'meta_whatsapp' };
    }

    return new Response(
      JSON.stringify({
        report: inserted,
        whatsapp_configured: Boolean((twilioSid && twilioToken) || (waToken && waPhoneId)),
        whatsapp_result: whatsappResult,
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
