import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

interface FlyingItem {
  id: number;
  imageUrl: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

const EVENT_NAME = 'unitech:fly-to-cart';

export function triggerFlyToCart(sourceEl: HTMLElement | null, imageUrl?: string | null) {
  if (typeof window === 'undefined' || !sourceEl || !imageUrl) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const cartEl = document.querySelector('[data-cart-icon="true"]');
  if (!cartEl) return;

  const srcRect = sourceEl.getBoundingClientRect();
  const cartRect = cartEl.getBoundingClientRect();

  window.dispatchEvent(
    new CustomEvent(EVENT_NAME, {
      detail: {
        id: Date.now() + Math.random(),
        imageUrl,
        startX: srcRect.left + srcRect.width / 2 - 22,
        startY: srcRect.top + srcRect.height / 2 - 22,
        endX: cartRect.left + cartRect.width / 2 - 22,
        endY: cartRect.top + cartRect.height / 2 - 22,
      },
    })
  );
}

export default function FlyToCartLayer() {
  const [items, setItems] = useState<FlyingItem[]>([]);

  useEffect(() => {
    const onFly = (e: Event) => {
      const detail = (e as CustomEvent<FlyingItem>).detail;
      if (!detail) return;
      setItems((prev) => [...prev, detail]);
      window.setTimeout(() => {
        setItems((prev) => prev.filter((item) => item.id !== detail.id));
      }, 700);
    };

    window.addEventListener(EVENT_NAME, onFly);
    return () => window.removeEventListener(EVENT_NAME, onFly);
  }, []);

  return (
    <div className="fixed inset-0 z-50 pointer-events-none overflow-hidden">
      <AnimatePresence>
        {items.map((item) => (
          <motion.div
            key={item.id}
            initial={{
              x: item.startX,
              y: item.startY,
              scale: 1,
              opacity: 1,
            }}
            animate={{
              x: item.endX,
              y: item.endY,
              scale: 0.35,
              opacity: 0.25,
            }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
            className="fixed top-0 left-0 w-11 h-11 rounded-full shadow-lg border-2 border-brand-500 bg-white dark:bg-zinc-900 overflow-visible"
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
  );
}
