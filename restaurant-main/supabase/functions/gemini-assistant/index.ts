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

    const { data: isAdmin, error: adminError } = await supabase.rpc('is_admin');
    if (adminError || !isAdmin) {
      return new Response(JSON.stringify({ error: 'Forbidden' }), {
        status: 403,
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

    const [analyticsRes, menuRes, activeOrdersRes, feedbackRes, chefRequestsRes] = await Promise.all([
      supabase.rpc('get_advanced_analytics', { p_range: range }),
      supabase.from('menu_items').select('name, category, price, is_veg, is_available, prep_time_minutes').eq('is_available', true).limit(50),
      supabase.from('orders').select('id, table_id, status, payment_status, grand_total, created_at').neq('status', 'cancelled').order('created_at', { ascending: false }).limit(15),
      supabase.from('customer_feedback').select('rating, comment, created_at').order('created_at', { ascending: false }).limit(20),
      supabase.from('chef_requests').select('chef_email, message, status, created_at').order('created_at', { ascending: false }).limit(20),
    ]);
    const { data: analytics, error: rpcError } = analyticsRes;
    if (rpcError) {
      console.error('gemini-assistant get_advanced_analytics error:', rpcError);
      return new Response(JSON.stringify({ error: rpcError.message }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const prompt = `You are the AI Business & Restaurant Assistant for Unitech Restaurant (South Indian Kitchen, India).
Use ONLY the verified database metrics and live restaurant context below to answer the question. Never invent or guess any numbers, prices, or statuses.
Always respond in clear English and format all currency amounts strictly in Indian Rupees (₹ / INR, never $).

Verified Database Metrics (Range: ${range}):
${JSON.stringify(analytics, null, 2)}

Live Menu Items (Available):
${JSON.stringify(menuRes.data ?? [], null, 2)}

Recent / Active Orders:
${JSON.stringify(activeOrdersRes.data ?? [], null, 2)}

Recent Customer Feedback:
${JSON.stringify(feedbackRes.data ?? [], null, 2)}

Recent Chef Requests / Kitchen Issues:
${JSON.stringify(chefRequestsRes.data ?? [], null, 2)}

Question: ${question}

Provide a clear, concise, well-structured response:
- Lead with key KPIs, use short bullet points, and use compact markdown tables when comparing items or days.
- When relevant (or when analyzing feedback/operations), explicitly cover:
  1. **Key Issues Detected** (Customer Feedback vs Chef Problems)
  2. **Potential Risks**
  3. **Recommended Approach & Actionable Suggestions**
- When the data warrants a visual comparison (e.g. top dishes, daily revenue/orders, category breakdown), include a single fenced code block with language \`chart\` containing valid JSON in this exact format:
\`\`\`chart
{"title":"Short Chart Title","data":[{"label":"Item A","value":120},{"label":"Item B","value":95}]}
\`\`\``;

    const models = ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];
    let geminiRes: Response | null = null;
    let errText = '';
    for (const model of models) {
      for (let attempt = 0; attempt < 2; attempt++) {
        geminiRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
            }),
          }
        );
        if (geminiRes.ok) break;
        errText = await geminiRes.text();
        if (geminiRes.status === 429 || geminiRes.status === 503) {
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        break;
      }
      if (geminiRes?.ok) break;
    }

    if (!geminiRes || !geminiRes.ok) {
      console.error('gemini-assistant Gemini API error:', geminiRes?.status, errText);
      return new Response(
        JSON.stringify({
          error: `Gemini AI is temporarily busy (HTTP ${geminiRes?.status ?? 503}). Please try again in a moment.`,
        }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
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
