import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useCart } from '@/context/CartContext';

interface FallingFood {
  id: number;
  imageUrl: string;
}

const EVENT_NAME = 'unitech:fly-to-cart';

export default function FloatingMiniBasket() {
  const { count, items } = useCart();
  const navigate = useNavigate();
  const [fallingItems, setFallingItems] = useState<FallingFood[]>([]);
  const [bouncing, setBouncing] = useState(false);
  const [glowing, setGlowing] = useState(false);

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    const onAdd = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: number; imageUrl?: string }>).detail;
      if (!detail?.imageUrl || prefersReducedMotion) return;

      const id = detail.id ?? Date.now() + Math.random();
      setFallingItems((prev) => [...prev, { id, imageUrl: detail.imageUrl! }]);

      window.setTimeout(() => {
        setBouncing(true);
        setGlowing(true);
        window.setTimeout(() => setBouncing(false), 320);
        window.setTimeout(() => setGlowing(false), 450);
      }, 420);

      window.setTimeout(() => {
        setFallingItems((prev) => prev.filter((item) => item.id !== id));
      }, 650);
    };

    window.addEventListener(EVENT_NAME, onAdd);
    return () => window.removeEventListener(EVENT_NAME, onAdd);
  }, [prefersReducedMotion]);

  const previewItems = items.filter((c) => Boolean(c.item.image_url)).slice(-3);

  return (
    <div
      style={{ perspective: '700px' }}
      className="fixed bottom-20 right-4 sm:bottom-6 sm:right-6 z-40 flex flex-col items-center pointer-events-none"
    >
      {/* Interactive 3D Basket Container */}
      <motion.button
        type="button"
        onClick={() => navigate('/cart')}
        animate={
          bouncing
            ? { scale: [1, 1.14, 0.94, 1.03, 1], y: [0, 3, -2, 0] }
            : { scale: 1, y: 0 }
        }
        transition={{ duration: 0.34, ease: 'easeOut' }}
        aria-label={`View cart (${count} items)`}
        className="pointer-events-auto relative w-20 h-20 flex items-end justify-center group outline-none focus:outline-none focus-visible:outline-none ring-0 focus:ring-0"
      >
        {/* Landing Glow */}
        <div
          className={`absolute bottom-1 w-16 h-6 rounded-full bg-amber-400/50 blur-md transition-opacity duration-300 ${
            glowing ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {/* Back Rim & Dark Interior Opening (z-10) */}
        <div className="absolute bottom-7 w-14 h-4 rounded-[100%] bg-gradient-to-b from-amber-950 to-black shadow-inner z-10" />

        {/* Dynamic Food Thumbnails Peeking Inside Basket (z-10) */}
        <div className="absolute bottom-8 left-1/2 -translate-x-1/2 flex items-center justify-center -space-x-2 z-10 pointer-events-none">
          {previewItems.map((cartItem, idx) => (
            <img
              key={cartItem.item.id}
              src={cartItem.item.image_url ?? undefined}
              alt=""
              style={{ transform: `rotate(${(idx - 1) * 10}deg)` }}
              className="w-6 h-6 rounded-full object-cover border border-amber-300/80 shadow-md"
            />
          ))}
        </div>

        {/* Falling Food Items Dropping Into Opening (z-10, clipped below rim by front body z-20) */}
        <div className="absolute -top-12 left-1/2 -translate-x-1/2 w-14 h-24 z-10 pointer-events-none">
          <AnimatePresence>
            {fallingItems.map((item) => (
              <motion.div
                key={item.id}
                initial={{ y: -24, scale: 1.05, rotateZ: -14, opacity: 1 }}
                animate={{ y: 58, scale: 0.5, rotateZ: 18, opacity: 0.9 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.52, ease: [0.32, 0, 0.67, 0] }}
                className="absolute left-1/2 -translate-x-1/2 top-0 w-11 h-11 rounded-full border-2 border-amber-400 bg-zinc-900 shadow-xl overflow-visible"
              >
                <img
                  src={item.imageUrl}
                  alt=""
                  className="w-full h-full object-cover rounded-full"
                />
                <span className="absolute -top-2 -right-2 px-1.5 py-0.5 text-[10px] font-bold rounded-full bg-brand-500 text-white shadow">
                  +1
                </span>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>

        {/* Front 3D Woven Basket Body (z-20) */}
        <div className="relative z-20 w-16 h-10 rounded-b-2xl rounded-t-sm bg-gradient-to-b from-amber-600 via-amber-700 to-amber-900 border-t-2 border-amber-300/70 shadow-2xl shadow-black/50 overflow-hidden group-hover:brightness-110 transition">
          {/* Woven texture */}
          <div
            className="absolute inset-0 opacity-35"
            style={{
              backgroundImage:
                'repeating-linear-gradient(45deg, transparent, transparent 4px, rgba(0,0,0,0.35) 4px, rgba(0,0,0,0.35) 6px), repeating-linear-gradient(-45deg, transparent, transparent 4px, rgba(255,255,255,0.18) 4px, rgba(255,255,255,0.18) 6px)',
            }}
          />
          {/* Glossy rim highlight */}
          <div className="absolute top-0 inset-x-1 h-1 rounded-full bg-white/30" />
        </div>

        {/* Item Count Badge (z-30) */}
        {count > 0 && (
          <span className="absolute top-5 right-0 z-30 min-w-[22px] h-[22px] px-1.5 flex items-center justify-center rounded-full bg-brand-500 text-white text-xs font-bold shadow-lg border border-white/30">
            {count}
          </span>
        )}
      </motion.button>
    </div>
  );
}
