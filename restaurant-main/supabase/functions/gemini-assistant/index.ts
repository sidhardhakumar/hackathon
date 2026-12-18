import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const geminiKey = Deno.env.get('GEMINI_API_KEY')?.trim();
    if (!geminiKey) {
      return new Response(JSON.stringify({ error: 'GEMINI_API_KEY is not configured on the server.' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const authHeader = req.headers.get('Authorization') ?? '';
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { question, range = 'month' } = await req.json();
    if (!question || typeof question !== 'string' || question.trim().length > 500) {
      return new Response(JSON.stringify({ error: 'Question must be a string under 500 characters.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const [analyticsRes, menuRes, activeOrdersRes] = await Promise.all([
      supabase.rpc('get_advanced_analytics', { p_range: range }),
      supabase.from('menu_items').select('name, category, price, is_veg, is_available, prep_time_minutes').eq('is_available', true).limit(50),
      supabase.from('orders').select('id, table_id, status, payment_status, grand_total, created_at').neq('status', 'cancelled').order('created_at', { ascending: false }).limit(15),
    ]);
    const { data: analytics, error: rpcError } = analyticsRes;
    if (rpcError) {
      console.error('gemini-assistant get_advanced_analytics error:', rpcError);
      return new Response(JSON.stringify({ error: rpcError.message }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const prompt = `You are the AI Business & Restaurant Assistant for Spicy Spoon Restaurant.
Use ONLY the verified database metrics and live restaurant context below to answer the question. Never invent or guess any numbers, prices, or statuses.

Verified Database Metrics (Range: ${range}):
${JSON.stringify(analytics, null, 2)}

Live Menu Items (Available):
${JSON.stringify(menuRes.data ?? [], null, 2)}

Recent / Active Orders:
${JSON.stringify(activeOrdersRes.data ?? [], null, 2)}

Question: ${question}

Provide a clear, concise, actionable response explaining trends, anomalies, menu details, or order/check-in status.`;

    const geminiRes = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
        }),
      }
    );

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      console.error('gemini-assistant Gemini API error:', geminiRes.status, errText);
      return new Response(JSON.stringify({ error: `Gemini API error (${geminiRes.status}): ${errText}` }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const geminiJson = await geminiRes.json();
    const answer =
      geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text ??
      'No response generated.';

    return new Response(JSON.stringify({ answer, metrics: analytics }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('gemini-assistant error:', err);
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
