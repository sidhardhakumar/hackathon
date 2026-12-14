import { motion } from 'framer-motion';
import { Plus, Star, Clock, Leaf, Drumstick } from 'lucide-react';
import type { MenuItem } from '@/lib/types';
import { formatCurrency } from '@/lib/format';
import { useCart } from '@/context/CartContext';
import { useToast } from '@/context/ToastContext';
import { useLanguage } from '@/context/LanguageContext';
import { triggerFlyToCart } from '@/components/FlyToCartLayer';

interface Props {
  item: MenuItem;
  index?: number;
}

export default function FoodCard({ item, index = 0 }: Props) {
  const { add } = useCart();
  const { notify } = useToast();
  const { t } = useLanguage();

  const handleAdd = (e: React.MouseEvent<HTMLButtonElement>) => {
    add(item);
    triggerFlyToCart(e.currentTarget, item.image_url);
    notify(`${item.name} ${t('menu_added_toast')}`);
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 30 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '-50px' }}
      transition={{ duration: 0.4, delay: (index % 8) * 0.05 }}
      whileHover={{ y: -6 }}
      className="group relative bg-white dark:bg-zinc-900 rounded-2xl overflow-hidden border border-zinc-200 dark:border-zinc-800 shadow-sm hover:shadow-2xl hover:shadow-brand-500/10 transition-shadow"
    >
      {/* Image area */}
      <div className={`relative h-40 overflow-hidden ${item.image_url ? '' : `bg-gradient-to-br ${item.gradient}`}`}>
        {item.image_url ? (
          <img
            src={
              item.image_url.includes('images.pexels.com') && !item.image_url.includes('w=')
                ? `${item.image_url}${item.image_url.includes('?') ? '&' : '?'}auto=compress&cs=tinysrgb&w=400`
                : item.image_url
            }
            alt={item.name}
            loading="lazy"
            decoding="async"
            className="absolute inset-0 w-full h-full object-cover transition-transform duration-500 group-hover:scale-110"
          />
        ) : (
          <div className="absolute inset-0 opacity-20 group-hover:opacity-30 transition-opacity"
            style={{
              backgroundImage: `url("data:image/svg+xml,%3Csvg width='60' height='60' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M30 5l5 15h15l-12 9 5 16-13-9-13 9 5-16-12-9h15z' fill='white' opacity='0.3'/%3E%3C/svg%3E")`,
            }}
          />
        )}
        <div className="absolute top-3 left-3 flex items-center gap-1.5 px-2 py-1 rounded-md bg-black/40 backdrop-blur-sm">
          {item.is_veg ? (
            <Leaf className="w-3 h-3 text-emerald-400" />
          ) : (
            <Drumstick className="w-3 h-3 text-rose-400" />
          )}
          <span className="text-[10px] font-semibold text-white uppercase">
            {item.is_veg ? t('menu_veg') : t('menu_nonveg')}
          </span>
        </div>
        <div className="absolute top-3 right-3 flex items-center gap-1 px-2 py-1 rounded-md bg-black/40 backdrop-blur-sm">
          <Star className="w-3 h-3 text-amber-400 fill-amber-400" />
          <span className="text-[10px] font-semibold text-white">{item.rating}</span>
        </div>
        <div className="absolute bottom-3 left-3 flex items-center gap-1 px-2 py-1 rounded-md bg-black/40 backdrop-blur-sm">
          <Clock className="w-3 h-3 text-white" />
          <span className="text-[10px] font-semibold text-white">{item.prep_time} min</span>
        </div>
      </div>

      {/* Content */}
      <div className="p-4">
        <h3 className="font-semibold text-zinc-900 dark:text-white text-base mb-1">{item.name}</h3>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 line-clamp-2 mb-3 h-8">
          {item.description}
        </p>
        <div className="flex items-center justify-between">
          <span className="text-lg font-bold text-zinc-900 dark:text-white">
            {formatCurrency(item.price)}
          </span>
          <button
            onClick={handleAdd}
            disabled={!item.is_available}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold shadow-md shadow-brand-500/30 hover:scale-105 active:scale-95 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Plus className="w-4 h-4" />
            {t('menu_add')}
          </button>
        </div>
      </div>
    </motion.div>
  );
}
