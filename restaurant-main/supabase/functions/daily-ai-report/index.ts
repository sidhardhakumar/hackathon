import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function getYesterdayISTDate(): string {
  const now = new Date();
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000 - 24 * 60 * 60 * 1000;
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
      const { data: isAdmin } = user ? await userClient.rpc('is_admin') : { data: false };
      if (!user || !isAdmin) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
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

    const reportDate = getYesterdayISTDate();

    // Prevent duplicate daily reports
    const { data: existing } = await supabase
      .from('daily_ai_reports')
      .select('*')
      .eq('report_date', reportDate)
      .maybeSingle();

    if (existing) {
      return new Response(JSON.stringify({ report: existing, deduplicated: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Fetch yesterday's IST data
    const dayStart = `${reportDate}T00:00:00+05:30`;
    const dayEnd = `${reportDate}T23:59:59+05:30`;

    const [ordersRes, checkinsRes] = await Promise.all([
      supabase.from('orders').select('total, payment_status').gte('created_at', dayStart).lte('created_at', dayEnd),
      supabase.from('checkins').select('payment_status, booking_status, mobile, selected_seats').gte('checked_in_at', dayStart).lte('checked_in_at', dayEnd),
    ]);

    const orders = ordersRes.data ?? [];
    const checkins = checkinsRes.data ?? [];

    const metrics = {
      report_date: reportDate,
      total_revenue: orders.filter((o) => o.payment_status === 'paid').reduce((s, o) => s + Number(o.total || 0), 0),
      total_orders: orders.length,
      paid_orders: orders.filter((o) => o.payment_status === 'paid').length,
      total_bookings: checkins.length,
      approved_bookings: checkins.filter((c) => c.payment_status === 'approved').length,
      pending_bookings: checkins.filter((c) => c.payment_status === 'pending').length,
      rejected_bookings: checkins.filter((c) => c.payment_status === 'rejected').length,
      unique_customers: new Set(checkins.map((c) => c.mobile)).size,
    };

    const prompt = `Generate a daily 8:00 AM IST executive summary and a natural spoken voice briefing script for Spicy Spoon Restaurant for ${reportDate} using ONLY these verified metrics:
${JSON.stringify(metrics, null, 2)}

Return valid JSON with two keys:
- "summary_text": concise markdown report with revenue, bookings, customers, payment status, trends, and 3 actionable suggestions.
- "voice_script": natural, friendly 30-second spoken morning briefing script.`;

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

    const { data: inserted, error: insertError } = await supabase
      .from('daily_ai_reports')
      .insert({
        report_date: reportDate,
        summary_text: parsed.summary_text ?? 'Daily report generated.',
        voice_script: parsed.voice_script ?? 'Good morning. Your daily restaurant briefing is ready.',
        metrics,
      })
      .select()
      .single();

    if (insertError) throw insertError;

    // Send via Twilio WhatsApp Sandbox (if configured) or Meta WhatsApp Cloud API
    const twilioSid = Deno.env.get('TWILIO_ACCOUNT_SID');
    const twilioToken = Deno.env.get('TWILIO_AUTH_TOKEN');
    const twilioFrom = Deno.env.get('TWILIO_WHATSAPP_FROM') || 'whatsapp:+14155238886';
    const waToken = Deno.env.get('WHATSAPP_ACCESS_TOKEN');
    const waPhoneId = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID');
    const waRecipient = Deno.env.get('WHATSAPP_ADMIN_PHONE') || '919347722858';

    const sendTwilioWhatsApp = async (bodyText: string) => {
      const to = waRecipient.startsWith('whatsapp:') ? waRecipient : `whatsapp:+${waRecipient.replace(/^\+/, '')}`;
      const form = new URLSearchParams({ From: twilioFrom, To: to, Body: bodyText });
      const auth = btoa(`${twilioSid}:${twilioToken}`);
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const json = await res.json();
      await supabase.from('whatsapp_delivery_logs').upsert(
        {
          report_date: reportDate,
          recipient: to,
          message_type: 'text',
          status: res.ok && json?.sid ? 'sent' : 'failed',
          attempts: 1,
          whatsapp_message_id: json?.sid ?? null,
          error_message: res.ok ? null : JSON.stringify(json),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'report_date,recipient,message_type' }
      );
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

    if (twilioSid && twilioToken) {
      await sendTwilioWhatsApp(`📊 *Spicy Spoon Daily Report (${reportDate})*\n\n${inserted.summary_text}`);
    } else if (waToken && waPhoneId) {
      await sendWithRetry('text', {
        type: 'text',
        text: { body: `📊 *Spicy Spoon Daily Report (${reportDate})*\n\n${inserted.summary_text}` },
      });
    }

    return new Response(
      JSON.stringify({ report: inserted, whatsapp_configured: Boolean((twilioSid && twilioToken) || (waToken && waPhoneId)) }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
