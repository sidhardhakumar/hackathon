import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';
import {
  QrCode, UtensilsCrossed, ChefHat, Receipt, Star, ArrowRight,
  Quote, Sparkles, Heart,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useEffect, useRef, useState } from 'react';
import type { Review } from '@/lib/types';
import { useLanguage } from '@/context/LanguageContext';

const features = [
  { icon: QrCode, title: 'QR Table Ordering', desc: 'Scan, browse, and order from your table instantly.' },
  { icon: ChefHat, title: 'Live Kitchen', desc: 'Watch your order move from received to served in real time.' },
  { icon: Receipt, title: 'Digital Billing', desc: 'Itemized invoices with GST, printable and downloadable.' },
  { icon: UtensilsCrossed, title: '40+ Dishes', desc: 'Authentic South Indian menu across seven categories.' },
];

export default function Landing() {
  const { t } = useLanguage();
  const [reviews, setReviews] = useState<Pick<Review, 'id' | 'rating' | 'comment' | 'is_demo'>[]>([]);

  const reviewsAnchor = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const anchor = reviewsAnchor.current;
    const request = new AbortController();
    const loadReviews = () => {
      void supabase.rpc('get_public_reviews').abortSignal(request.signal)
        .then(({ data }) => { if (!request.signal.aborted && Array.isArray(data)) setReviews(data); });
    };

    if (!anchor || typeof IntersectionObserver === 'undefined') {
      loadReviews();
      return () => request.abort();
    }

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        loadReviews();
      }
    }, { rootMargin: '400px' });
    observer.observe(anchor);

    return () => {
      observer.disconnect();
      request.abort();
    };
  }, []);

  const displayReviews = reviews.slice(0, 3).map((r) => ({
    name: t('feedback_guest'), role: r.is_demo ? 'DEMO' : '', avatar: '★',
    rating: r.rating, text: r.comment,
  }));

  return (
    <div className="overflow-hidden">
      {/* Hero */}
      <section className="relative min-h-screen flex items-center justify-center">
        <div className="absolute inset-0">
          <img
            src="https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=1280"
            srcSet={[640, 960, 1280, 1920].map((width) => `https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=${width} ${width}w`).join(', ')}
            sizes="100vw"
            fetchPriority="high"
            alt="South Indian food"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 hero-overlay" />
        </div>

        {/* Floating food cards */}
        <motion.div
          className="absolute top-32 left-8 hidden lg:block"
          animate={{ y: [0, -15, 0] }}
          transition={{ duration: 5, repeat: Infinity, ease: 'easeInOut' }}
        >
          <div className="glass rounded-2xl p-3 w-40 shadow-2xl">
            <div className="h-24 rounded-xl bg-gradient-to-br from-amber-400 to-orange-500 mb-2" />
            <p className="text-sm font-semibold text-white">Masala Dosa</p>
            <p className="text-xs text-amber-200">₹120</p>
          </div>
        </motion.div>
        <motion.div
          className="absolute bottom-40 right-12 hidden lg:block"
          animate={{ y: [0, 15, 0] }}
          transition={{ duration: 6, repeat: Infinity, ease: 'easeInOut', delay: 1 }}
        >
          <div className="glass rounded-2xl p-3 w-40 shadow-2xl">
            <div className="h-24 rounded-xl bg-gradient-to-br from-red-500 to-rose-700 mb-2" />
            <p className="text-sm font-semibold text-white">Chicken Biryani</p>
            <p className="text-xs text-orange-200">₹240</p>
          </div>
        </motion.div>
        <motion.div
          className="absolute top-1/3 right-24 hidden xl:block"
          animate={{ y: [0, -12, 0] }}
          transition={{ duration: 7, repeat: Infinity, ease: 'easeInOut', delay: 2 }}
        >
          <div className="glass rounded-2xl p-3 w-36 shadow-2xl">
            <div className="h-20 rounded-xl bg-gradient-to-br from-green-400 to-emerald-600 mb-2" />
            <p className="text-sm font-semibold text-white">Filter Coffee</p>
            <p className="text-xs text-emerald-200">₹50</p>
          </div>
        </motion.div>

        <div className="relative z-10 text-center px-4 max-w-4xl mx-auto">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.2 }}
            className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full glass mb-6"
          >
            <Sparkles className="w-4 h-4 text-amber-400" />
            <span className="text-sm font-medium text-white">{t('hero_badge')}</span>
          </motion.div>

          <motion.h1
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.3, duration: 0.6 }}
            className="font-display text-5xl sm:text-6xl lg:text-7xl font-bold text-white leading-tight mb-6"
          >
            {t('hero_title_1')} <span className="gradient-text">{t('hero_title_highlight')}</span><br />{t('hero_title_2')}
          </motion.h1>

          <motion.p
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.5, duration: 0.6 }}
            className="text-lg text-zinc-200 mb-8 max-w-2xl mx-auto"
          >
            {t('hero_subtitle')}
          </motion.p>

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.7, duration: 0.6 }}
            className="flex flex-col sm:flex-row gap-4 justify-center"
          >
            <Link
              to="/menu"
              className="group inline-flex items-center justify-center gap-2 px-8 py-3.5 rounded-xl bg-gradient-to-r from-brand-500 to-brand-600 text-white font-semibold shadow-xl shadow-brand-500/40 hover:scale-105 transition-all"
            >
              {t('hero_order_now')}
              <ArrowRight className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
            </Link>
            <Link
              to="/checkin"
              className="inline-flex items-center justify-center gap-2 px-8 py-3.5 rounded-xl glass text-white font-semibold hover:bg-white/10 transition-all"
            >
              <QrCode className="w-5 h-5" />
              {t('hero_checkin')}
            </Link>
          </motion.div>
        </div>

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 1.5 }}
          className="absolute bottom-8 left-1/2 -translate-x-1/2"
        >
          <div className="w-6 h-10 rounded-full border-2 border-white/30 flex justify-center pt-2">
            <motion.div
              animate={{ y: [0, 8, 0] }}
              transition={{ duration: 1.5, repeat: Infinity }}
              className="w-1 h-1.5 rounded-full bg-white/60"
            />
          </div>
        </motion.div>
      </section>

      {/* Features */}
      <section className="py-20">
        <div className="max-w-6xl mx-auto px-4">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            className="text-center mb-12"
          >
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-zinc-900 dark:text-white mb-3">
              {t('why_dine_title')}
            </h2>
            <p className="text-zinc-500 dark:text-zinc-400">{t('why_dine_sub')}</p>
          </motion.div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {features.map((f, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, y: 30 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ delay: i * 0.1 }}
                whileHover={{ y: -6 }}
                className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800 hover:shadow-xl hover:shadow-brand-500/10 transition-shadow"
              >
                <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 flex items-center justify-center mb-4 shadow-lg shadow-brand-500/30">
                  <f.icon className="w-6 h-6 text-white" />
                </div>
                <h3 className="font-semibold text-zinc-900 dark:text-white mb-2">{f.title}</h3>
                <p className="text-sm text-zinc-500 dark:text-zinc-400">{f.desc}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* Image slider / showcase */}
      <section className="py-20 bg-zinc-50 dark:bg-zinc-950/50">
        <div className="max-w-6xl mx-auto px-4">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            className="text-center mb-12"
          >
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-zinc-900 dark:text-white mb-3">
              {t('signature_title')}
            </h2>
            <p className="text-zinc-500 dark:text-zinc-400">Crafted with tradition, served with pride</p>
          </motion.div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { name: 'Masala Dosa', img: 'https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=600', price: '₹120' },
              { name: 'Chicken Biryani', img: 'https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=600', price: '₹240' },
              { name: 'Filter Coffee', img: 'https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=600', price: '₹50' },
              { name: 'Gulab Jamun', img: 'https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=600', price: '₹90' },
            ].map((dish, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, scale: 0.9 }}
                whileInView={{ opacity: 1, scale: 1 }}
                viewport={{ once: true }}
                transition={{ delay: i * 0.1 }}
                className="relative rounded-2xl overflow-hidden group cursor-pointer aspect-[3/4]"
              >
                <img src={dish.img} alt={dish.name} loading="lazy" decoding="async" className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500" />
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
                <div className="absolute bottom-0 left-0 right-0 p-4">
                  <p className="text-white font-semibold">{dish.name}</p>
                  <p className="text-brand-300 text-sm">{dish.price}</p>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* Testimonials */}
      <div ref={reviewsAnchor} className="h-px" aria-hidden="true" />
      {displayReviews.length > 0 && <section className="py-20">
        <div className="max-w-6xl mx-auto px-4">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            className="text-center mb-12"
          >
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-zinc-900 dark:text-white mb-3">
              {t('guests_say_title')}
            </h2>
          </motion.div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {displayReviews.map((t, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, y: 30 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ delay: i * 0.1 }}
                className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800 relative"
              >
                <Quote className="w-8 h-8 text-brand-500/20 absolute top-4 right-4" />
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-12 h-12 rounded-full bg-gradient-to-br from-brand-400 to-brand-600 flex items-center justify-center text-white font-bold">
                    {t.avatar}
                  </div>
                  <div>
                    <p className="font-semibold text-zinc-900 dark:text-white">{t.name}</p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">{t.role}</p>
                  </div>
                </div>
                <div className="flex gap-0.5 mb-3">
                  {[...Array(t.rating)].map((_, j) => (
                    <Star key={j} className="w-4 h-4 text-amber-400 fill-amber-400" />
                  ))}
                </div>
                <p className="text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed">"{t.text}"</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>}

      {/* CTA */}
      <section className="py-20 bg-gradient-to-br from-brand-500 to-brand-700">
        <div className="max-w-4xl mx-auto px-4 text-center">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
          >
            <Heart className="w-12 h-12 text-white mx-auto mb-4" />
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-white mb-4">
              {t('ready_title')}
            </h2>
            <p className="text-white/80 mb-8 max-w-xl mx-auto">
              Find a table, scan the QR code, and let us serve you the best South Indian food in town.
            </p>
            <Link
              to="/menu"
              className="inline-flex items-center gap-2 px-8 py-3.5 rounded-xl bg-white text-brand-600 font-semibold hover:scale-105 transition-all shadow-xl"
            >
              {t('browse_menu')}
              <ArrowRight className="w-5 h-5" />
            </Link>
          </motion.div>
        </div>
      </section>
    </div>
  );
}
