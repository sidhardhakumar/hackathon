import { Link, useLocation, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useState } from 'react';
import {
  ChefHat, Home, UtensilsCrossed, Info, HelpCircle, Phone,
  Search, Moon, Sun, ShoppingCart, Menu as MenuIcon, X, QrCode, Globe,
} from 'lucide-react';
import { useTheme } from '@/context/ThemeContext';
import { useCart } from '@/context/CartContext';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { LANG_LABELS, type Lang } from '@/lib/i18n';
import { ShieldCheck, LogOut } from 'lucide-react';

const links = [
  { to: '/', key: 'nav_home' as const, icon: Home },
  { to: '/menu', key: 'nav_menu' as const, icon: UtensilsCrossed },
  { to: '/checkin', key: 'nav_checkin' as const, icon: QrCode },
  { to: '/about', key: 'nav_about' as const, icon: Info },
  { to: '/help', key: 'nav_help' as const, icon: HelpCircle },
  { to: '/contact', key: 'nav_contact' as const, icon: Phone },
];

export default function Navbar() {
  const { theme, toggle } = useTheme();
  const { count } = useCart();
  const { isAdmin, isStaff, signOut } = useAuth();
  const { lang, setLang, t } = useLanguage();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [search, setSearch] = useState('');

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (search.trim()) {
      navigate(`/menu?q=${encodeURIComponent(search.trim())}`);
      setSearch('');
      setMobileOpen(false);
    }
  };

  return (
    <motion.nav
      initial={{ y: -80 }}
      animate={{ y: 0 }}
      transition={{ type: 'spring', stiffness: 200, damping: 25 }}
      className="fixed top-0 left-0 right-0 z-50 glass-strong border-b border-zinc-200/50 dark:border-zinc-800/50"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Logo */}
          <Link to="/" className="flex items-center gap-2 group">
            <motion.div
              whileHover={{ rotate: -10, scale: 1.1 }}
              className="w-10 h-10 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 flex items-center justify-center shadow-lg shadow-brand-500/30"
            >
              <ChefHat className="w-6 h-6 text-white" />
            </motion.div>
            <div className="hidden sm:block">
              <span className="font-display text-lg font-bold text-zinc-900 dark:text-white leading-none">
               Multy-Speciality Restaurant
              </span>
              <p className="text-[10px] text-brand-600 dark:text-brand-400 font-medium tracking-wider uppercase">
                South Indian Kitchen
              </p>
            </div>
          </Link>

          {/* Top nav */}
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar mx-2">
            {links.map((l) => {
              const active = location.pathname === l.to;
              return (
                <Link
                  key={l.to}
                  to={l.to}
                  className={`relative px-2.5 lg:px-3.5 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
                    active
                      ? 'text-brand-600 dark:text-brand-400'
                      : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white'
                  }`}
                >
                  {t(l.key)}
                  {active && (
                    <motion.div
                      layoutId="nav-active"
                      className="absolute inset-0 bg-brand-500/10 rounded-lg -z-10"
                    />
                  )}
                </Link>
              );
            })}
          </div>

          {/* Right actions */}
          <div className="flex items-center gap-2">
            <form onSubmit={handleSearch} className="hidden lg:flex items-center">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('nav_search_placeholder')}
                  className="w-44 pl-9 pr-3 py-2 text-sm rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:bg-white dark:focus:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-brand-500/20 transition text-zinc-700 dark:text-zinc-200"
                />
              </div>
            </form>

            <Link
              to="/cart"
              className="relative p-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
            >
              <ShoppingCart className="w-5 h-5 text-zinc-700 dark:text-zinc-200" />
              <AnimatePresence>
                {count > 0 && (
                  <motion.span
                    initial={{ scale: 0 }}
                    animate={{ scale: 1 }}
                    exit={{ scale: 0 }}
                    className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-brand-500 text-white text-[10px] font-bold flex items-center justify-center"
                  >
                    {count}
                  </motion.span>
                )}
              </AnimatePresence>
            </Link>

            <div className="flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-800">
              <Globe className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
              <select
                aria-label="Customer language"
                value={lang}
                onChange={(e) => setLang(e.target.value as Lang)}
                className="bg-transparent text-xs font-medium text-zinc-700 dark:text-zinc-200 focus:outline-none cursor-pointer"
              >
                {(Object.keys(LANG_LABELS) as Lang[]).map((code) => (
                  <option key={code} value={code} className="bg-white dark:bg-zinc-900">
                    {LANG_LABELS[code]}
                  </option>
                ))}
              </select>
            </div>

            <button
              onClick={toggle}
              className="p-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
            >
              {theme === 'dark' ? (
                <Sun className="w-5 h-5 text-amber-400" />
              ) : (
                <Moon className="w-5 h-5 text-zinc-700" />
              )}
            </button>

            {isStaff ? (
              <div className="hidden sm:flex items-center gap-2">
                <Link
                  to={isAdmin ? '/admin' : '/chef'}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gradient-to-r from-brand-500 to-brand-600 text-white text-sm font-semibold shadow-lg shadow-brand-500/30 hover:scale-105 transition-all"
                >
                  {isAdmin ? <ShieldCheck className="w-4 h-4" /> : <ChefHat className="w-4 h-4" />}
                  {isAdmin ? t('nav_admin') : t('nav_chef')}
                </Link>
                <button
                  onClick={() => { signOut(); navigate('/'); }}
                  className="p-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
                  title="Sign out"
                >
                  <LogOut className="w-5 h-5 text-zinc-600 dark:text-zinc-300" />
                </button>
              </div>
            ) : (
              <Link
                to="/admin/login"
                className="hidden sm:inline-flex px-4 py-2 rounded-lg bg-gradient-to-r from-brand-500 to-brand-600 text-white text-sm font-semibold shadow-lg shadow-brand-500/30 hover:shadow-brand-500/50 hover:scale-105 transition-all"
              >
                {t('nav_staff')}
              </Link>
            )}

            <button
              onClick={() => setMobileOpen((o) => !o)}
              className="md:hidden p-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
            >
              {mobileOpen ? <X className="w-5 h-5" /> : <MenuIcon className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile menu */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="md:hidden overflow-hidden border-t border-zinc-200 dark:border-zinc-800 glass-strong"
          >
            <div className="px-4 py-4 space-y-1">
              <form onSubmit={handleSearch} className="relative mb-3">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('nav_search_placeholder')}
                  className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none text-zinc-700 dark:text-zinc-200"
                />
              </form>
              {links.map((l) => (
                <Link
                  key={l.to}
                  to={l.to}
                  onClick={() => setMobileOpen(false)}
                  className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
                >
                  <l.icon className="w-4 h-4" />
                  {t(l.key)}
                </Link>
              ))}
              {isStaff ? (
                <div className="flex gap-2 mt-2">
                  <Link
                    to={isAdmin ? '/admin' : '/chef'}
                    onClick={() => setMobileOpen(false)}
                    className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-brand-500 text-white text-sm font-semibold"
                  >
                    {isAdmin ? <ShieldCheck className="w-4 h-4" /> : <ChefHat className="w-4 h-4" />}
                    {isAdmin ? t('nav_admin') : t('nav_chef')}
                  </Link>
                  <button
                    onClick={() => { signOut(); setMobileOpen(false); navigate('/'); }}
                    className="flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 text-sm font-semibold"
                  >
                    <LogOut className="w-4 h-4" /> Exit
                  </button>
                </div>
              ) : (
                <Link
                  to="/admin/login"
                  onClick={() => setMobileOpen(false)}
                  className="flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-brand-500 text-white text-sm font-semibold mt-2"
                >
                  {t('nav_staff_login')}
                </Link>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.nav>
  );
}
