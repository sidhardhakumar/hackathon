import { createContext, useContext, useState, type ReactNode } from 'react';
import type { CartItem, MenuItem } from '@/lib/types';

interface CartCtx {
  items: CartItem[];
  add: (item: MenuItem, qty?: number) => void;
  remove: (id: string) => void;
  updateQty: (id: string, qty: number) => void;
  clear: () => void;
  count: number;
  subtotal: number;
}

const Ctx = createContext<CartCtx | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);

  const add: CartCtx['add'] = (item, qty = 1) => {
    setItems((prev) => {
      const existing = prev.find((i) => i.item.id === item.id);
      if (existing) {
        return prev.map((i) =>
          i.item.id === item.id ? { ...i, quantity: i.quantity + qty } : i
        );
      }
      return [...prev, { item, quantity: qty }];
    });
  };

  const remove: CartCtx['remove'] = (id) => {
    setItems((prev) => prev.filter((i) => i.item.id !== id));
  };

  const updateQty: CartCtx['updateQty'] = (id, qty) => {
    if (qty <= 0) return remove(id);
    setItems((prev) =>
      prev.map((i) => (i.item.id === id ? { ...i, quantity: qty } : i))
    );
  };

  const clear = () => setItems([]);

  const count = items.reduce((s, i) => s + i.quantity, 0);
  const subtotal = items.reduce((s, i) => s + i.item.price * i.quantity, 0);

  return (
    <Ctx.Provider value={{ items, add, remove, updateQty, clear, count, subtotal }}>
      {children}
    </Ctx.Provider>
  );
}

export function useCart() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useCart must be used within CartProvider');
  return ctx;
}
