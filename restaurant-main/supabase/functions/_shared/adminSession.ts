import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { RequestError, secret } from './razorpay.ts';

export async function adminSession(request: Request) {
  const header = request.headers.get('Authorization');
  if (!header?.startsWith('Bearer ')) throw new RequestError(401, 'Sign in required');
  const client = createClient(secret('SUPABASE_URL'), secret('SUPABASE_ANON_KEY'), {
    global: { headers: { Authorization: header } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const user = await client.auth.getUser(header.slice(7));
  if (user.error || !user.data.user) throw new RequestError(401, 'Sign in required');
  const admin = await client.rpc('is_admin');
  if (admin.error || admin.data !== true) throw new RequestError(403, 'Admin access required');
  return client;
}
