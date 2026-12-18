import { BrowserRouter, Routes, Route, useLocation, Navigate } from 'react-router-dom';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import { Component, lazy, Suspense, useEffect, type ErrorInfo, type ReactNode } from 'react';
import { isSupabaseConfigured } from '@/lib/supabase';
import { ThemeProvider } from '@/context/ThemeContext';
import { CartProvider } from '@/context/CartContext';
import { ToastProvider } from '@/context/ToastContext';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { LanguageProvider, useLanguage } from '@/context/LanguageContext';
import Navbar from '@/components/Navbar';
import Footer from '@/components/Footer';
import Landing from '@/pages/Landing';
const Menu = lazy(() => import('@/pages/Menu'));
const Cart = lazy(() => import('@/pages/Cart'));
const Checkin = lazy(() => import('@/pages/Checkin'));
const SelectTable = lazy(() => import('@/pages/SelectTable'));
const TrackOrder = lazy(() => import('@/pages/TrackOrder'));
const Bill = lazy(() => import('@/pages/Bill'));
const AdminLogin = lazy(() => import('@/pages/AdminLogin'));
const ChefLogin = lazy(() => import('@/pages/ChefLogin'));
const About = lazy(() => import('@/pages/About'));
const Help = lazy(() => import('@/pages/Help'));
const Contact = lazy(() => import('@/pages/Contact'));
const NotFound = lazy(() => import('@/pages/NotFound'));

const AdminDashboard = lazy(() => import('@/pages/AdminDashboard'));
const ChefDashboard = lazy(() => import('@/pages/ChefDashboard'));

function RouteLoading() {
  const { t } = useLanguage();
  return <div className="grid min-h-[50vh] place-items-center" role="status">{t('ai_loading_generic')}</div>;
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return null;
}

function AdminRouteGuard({ children }: { children: React.ReactNode }) {
  const { isAdmin, isStaff, loading } = useAuth();
  if (loading) return <RouteLoading />;
  if (isAdmin) return <>{children}</>;
  if (isStaff) {
    console.warn('[AdminRouteGuard] Redirecting non-admin staff to /chef');
    return <Navigate to="/chef" replace />;
  }
  console.warn('[AdminRouteGuard] Redirecting unauthenticated user to /admin/login');
  return <Navigate to="/admin/login" replace />;
}

function ChefRouteGuard({ children }: { children: React.ReactNode }) {
  const { isStaff, loading } = useAuth();
  if (loading) return <RouteLoading />;
  if (isStaff) return <>{children}</>;
  console.warn('[ChefRouteGuard] Redirecting unauthenticated user to /chef/login');
  return <Navigate to="/chef/login" replace />;
}

function AnimatedRoutes() {
  const location = useLocation();

  return (
    <AnimatePresence initial={false} mode="wait">
      <motion.div
        key={location.pathname}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
      >
        <Suspense fallback={<RouteLoading />}>
        <Routes location={location}>
          <Route path="/" element={<Landing />} />
          <Route path="/menu" element={<Menu />} />
          <Route path="/cart" element={<Cart />} />
          <Route path="/checkin" element={<SelectTable />} />
          <Route path="/table" element={<SelectTable />} />
          <Route path="/table/:tableId" element={<Checkin onCheckin={(id, name) => {
            localStorage.setItem('tableId', id.toString());
            localStorage.setItem('customerName', name);
          }} />} />
          <Route path="/track" element={<TrackOrder />} />
          <Route path="/track/:orderId" element={<TrackOrder />} />
          <Route path="/bill/:orderId" element={<Bill />} />
          <Route path="/chef/login" element={<ChefLogin />} />
          <Route path="/chef" element={<ChefRouteGuard><ChefDashboard /></ChefRouteGuard>} />
          <Route path="/admin" element={<AdminRouteGuard><AdminDashboard /></AdminRouteGuard>} />
          <Route path="/admin/login" element={<AdminLogin />} />
          <Route path="/about" element={<About />} />
          <Route path="/help" element={<Help />} />
          <Route path="/contact" element={<Contact />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
        </Suspense>
      </motion.div>
    </AnimatePresence>
  );
}

class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Uncaught application error:', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 p-6 text-zinc-900 dark:text-zinc-100">
          <div className="max-w-md w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-sm">
            <h1 className="text-lg font-semibold mb-2">Something went wrong</h1>
            <p className="text-sm text-zinc-600 dark:text-zinc-400 mb-4">
              {this.state.error.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 text-sm font-medium"
            >
              Reload page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  if (!isSupabaseConfigured) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 p-6 text-zinc-900 dark:text-zinc-100">
        <div className="max-w-lg w-full rounded-xl border border-amber-200 dark:border-amber-900/50 bg-white dark:bg-zinc-900 p-6 shadow-sm">
          <h1 className="text-lg font-semibold mb-2">Supabase configuration required</h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400 mb-3">
            Missing <code className="px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800">VITE_SUPABASE_URL</code> or{' '}
            <code className="px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800">VITE_SUPABASE_ANON_KEY</code>.
          </p>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Copy <code className="px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800">.env.example</code> to{' '}
            <code className="px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800">.env</code> and fill in your Supabase project credentials, then restart the dev server.
          </p>
        </div>
      </div>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
    <ErrorBoundary>
      <ThemeProvider>
      <ToastProvider>
        <LanguageProvider>
          <AuthProvider>
            <CartProvider>
            <BrowserRouter>
            <ScrollToTop />
            <div className="min-h-screen flex flex-col bg-zinc-50 dark:bg-zinc-950">
              <Navbar />
              <div className="flex-1">
                <AnimatedRoutes />
              </div>
              <Footer />
            </div>
            </BrowserRouter>
            </CartProvider>
          </AuthProvider>
        </LanguageProvider>
      </ToastProvider>
    </ThemeProvider>
    </ErrorBoundary>
    </MotionConfig>
  );
}
