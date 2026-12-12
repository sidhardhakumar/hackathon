import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Home, ChefHat } from 'lucide-react';

export default function NotFound() {
  return (
    <div className="pt-20 min-h-screen flex items-center justify-center px-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        className="text-center"
      >
        <div className="relative inline-block mb-6">
          <ChefHat className="w-24 h-24 text-brand-500/20 mx-auto" />
          <motion.p
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.3 }}
            className="absolute inset-0 flex items-center justify-center font-display text-6xl font-bold gradient-text"
          >
            404
          </motion.p>
        </div>
        <h1 className="font-display text-2xl font-bold text-zinc-900 dark:text-white mb-2">
          Oops! Page not found
        </h1>
        <p className="text-zinc-500 dark:text-zinc-400 mb-6 max-w-sm mx-auto">
          The page you're looking for has been served to someone else. Let's get you back to the menu.
        </p>
        <Link
          to="/"
          className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-brand-500 text-white font-semibold hover:scale-105 transition"
        >
          <Home className="w-5 h-5" /> Back to Home
        </Link>
      </motion.div>
    </div>
  );
}
