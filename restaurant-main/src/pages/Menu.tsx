import { useEffect, useState, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Search, X, Leaf } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import type { Category, MenuItem } from '@/lib/types';
import FoodCard from '@/components/FoodCard';
import FloatingMiniBasket from '@/components/FloatingMiniBasket';
import { CardSkeleton } from '@/components/Loading';
import { useLanguage } from '@/context/LanguageContext';

export default function Menu() {
  const { t } = useLanguage();
  const [searchParams, setSearchParams] = useSearchParams();
  const [categories, setCategories] = useState<Category[]>([]);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [activeCat, setActiveCat] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [vegOnly, setVegOnly] = useState(false);
  const query = searchParams.get('q') || '';

  useEffect(() => {
    try {
      const cached = sessionStorage.getItem('unitech-menu-cache');
      if (cached) {
        const parsed = JSON.parse(cached) as { categories?: Category[]; items?: MenuItem[] };
        if (parsed.categories?.length) setCategories(parsed.categories);
        if (parsed.items?.length) setItems(parsed.items);
        setLoading(false);
      }
    } catch {
      // ignore storage errors
    }

    (async () => {
      const [{ data: cats }, { data: menu }] = await Promise.all([
        supabase.from('categories').select('*').order('sort_order'),
        supabase.from('menu_items').select('*').order('sort_order'),
      ]);
      if (cats) setCategories(cats as Category[]);
      if (menu) setItems(menu as MenuItem[]);
      setLoading(false);
      try {
        sessionStorage.setItem('unitech-menu-cache', JSON.stringify({ categories: cats ?? [], items: menu ?? [] }));
      } catch {
        // ignore storage errors
      }
    })();
  }, []);

  const filtered = useMemo(() => {
    let result = items;
    if (activeCat !== 'all') {
      result = result.filter((i) => i.category_id === activeCat);
    }
    if (vegOnly) {
      result = result.filter((i) => i.is_veg);
    }
    if (query.trim()) {
      const q = query.toLowerCase();
      result = result.filter(
        (i) => i.name.toLowerCase().includes(q) || i.description.toLowerCase().includes(q)
      );
    }
    return result;
  }, [items, activeCat, vegOnly, query]);

  const grouped = useMemo(() => {
    if (activeCat !== 'all' || query.trim()) return null;
    return categories.map((cat) => ({
      cat,
      dishes: items.filter((i) => i.category_id === cat.id),
    }));
  }, [categories, items, activeCat, query]);

  return (
    <div className="pt-20 min-h-screen">
      <FloatingMiniBasket />
      {/* Search + filters bar */}
      <div className="sticky top-16 z-30 glass-strong border-b border-zinc-200 dark:border-zinc-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4">
          <div className="flex flex-col sm:flex-row gap-3 items-center">
            <div className="relative flex-1 w-full">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
              <input
                value={query}
                onChange={(e) => setSearchParams(e.target.value ? { q: e.target.value } : {})}
                placeholder={t('menu_search')}
                className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20 text-sm text-zinc-900 dark:text-white transition"
              />
              {query && (
                <button
                  onClick={() => setSearchParams({})}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <button
              onClick={() => setVegOnly((v) => !v)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium transition shrink-0 ${
                vegOnly
                  ? 'bg-emerald-500 text-white'
                  : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
              }`}
            >
              <Leaf className="w-4 h-4" />
              {t('menu_pure_veg')}
            </button>
          </div>

          {/* Category pills */}
          <div className="flex gap-2 mt-3 overflow-x-auto no-scrollbar pb-1">
            <button
              onClick={() => setActiveCat('all')}
              className={`px-4 py-1.5 rounded-full text-sm font-medium whitespace-nowrap transition ${
                activeCat === 'all'
                  ? 'bg-brand-500 text-white'
                  : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700'
              }`}
            >
              {t('menu_all')}
            </button>
            {categories.map((c) => (
              <button
                key={c.id}
                onClick={() => setActiveCat(c.id)}
                className={`px-4 py-1.5 rounded-full text-sm font-medium whitespace-nowrap transition ${
                  activeCat === c.id
                    ? 'bg-brand-500 text-white'
                    : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                }`}
              >
                {c.name}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
            {Array.from({ length: 8 }).map((_, i) => <CardSkeleton key={i} />)}
          </div>
        ) : query.trim() || activeCat !== 'all' ? (
          <>
            <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-4">
              {filtered.length} dish{filtered.length !== 1 ? 'es' : ''} found
              {query && ` for "${query}"`}
            </p>
            {filtered.length === 0 ? (
              <div className="text-center py-20">
                <Search className="w-12 h-12 text-zinc-300 dark:text-zinc-700 mx-auto mb-4" />
                <p className="text-zinc-500 dark:text-zinc-400">{t('menu_no_dishes')}</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
                {filtered.map((item, i) => <FoodCard key={item.id} item={item} index={i} />)}
              </div>
            )}
          </>
        ) : grouped ? (
          grouped.map((group) => (
            group.dishes.length > 0 && (
              <div key={group.cat.id} className="mb-12">
                <motion.h2
                  initial={{ opacity: 0, x: -20 }}
                  whileInView={{ opacity: 1, x: 0 }}
                  viewport={{ once: true }}
                  className="font-display text-2xl font-bold text-zinc-900 dark:text-white mb-5 flex items-center gap-3"
                >
                  {group.cat.name}
                  <span className="text-sm font-normal text-zinc-400">
                    {group.dishes.length} items
                  </span>
                </motion.h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
                  {group.dishes.map((item, i) => <FoodCard key={item.id} item={item} index={i} />)}
                </div>
              </div>
            )
          ))
        ) : (
          <div className="flex items-center justify-center py-20">
            <div className="w-12 h-12 rounded-full border-4 border-zinc-200 dark:border-zinc-800 border-t-brand-500 animate-spin" />
          </div>
        )}
      </div>
    </div>
  );
}
