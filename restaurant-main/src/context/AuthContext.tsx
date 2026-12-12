import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';

interface StaffProfile {
  id: string;
  user_id: string;
  role: 'admin' | 'chef';
}

interface AuthCtx {
  session: Session | null;
  staff: StaffProfile | null;
  isAdmin: boolean;
  isStaff: boolean;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<{ error: string | null; role?: StaffProfile['role'] | null }>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [staff, setStaff] = useState<StaffProfile | null>(null);
  const [loading, setLoading] = useState(true);

  const loadStaff = async (uid: string): Promise<StaffProfile | null> => {
    const { data, error } = await supabase
      .from('staff')
      .select('*')
      .eq('user_id', uid)
      .maybeSingle();
    if (error) {
      setStaff(null);
      return null;
    }
    const profile = (data as StaffProfile | null) ?? null;
    setStaff(profile);
    return profile;
  };

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      if (data.session?.user) {
        loadStaff(data.session.user.id).finally(() => setLoading(false));
      } else {
        setLoading(false);
      }
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
      if (newSession?.user) {
        const uid = newSession.user.id;
        // Defer: calling supabase from inside this callback can deadlock the auth client.
        setTimeout(() => { void loadStaff(uid); }, 0);
      } else {
        setStaff(null);
      }
    });

    return () => { listener.subscription.unsubscribe(); };
  }, []);

  const signIn = async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return { error: error.message, role: null };
    // Load the role before the caller navigates, so protected pages don't flash "access denied".
    const profile = data.user ? await loadStaff(data.user.id) : null;
    return { error: null, role: profile?.role ?? null };
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    setStaff(null);
  };

  return (
    <Ctx.Provider value={{
      session,
      staff,
      isAdmin: staff?.role === 'admin',
      isStaff: staff !== null,
      loading,
      signIn,
      signOut,
    }}>
      {children}
    </Ctx.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
