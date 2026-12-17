import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { CheckCircle2, ChefHat, Bell, Utensils, ChevronRight, Sparkles } from 'lucide-react';
import type { OrderStatus } from '@/lib/types';

export type TrackerStageKey =
  | 'ORDER_RECEIVED'
  | 'COOKING_FOOD'
  | 'READY_TO_SERVE'
  | 'SERVED';

export interface TrackerStage {
  key: TrackerStageKey;
  orderStatus: OrderStatus;
  label: string;
  description: string;
  videoSrc: string;
  icon: typeof CheckCircle2;
}

export const TRACKER_STAGES: TrackerStage[] = [
  {
    key: 'ORDER_RECEIVED',
    orderStatus: 'received',
    label: 'Order Received',
    description: 'Ticket #2048',
    videoSrc: '/assets/videos/order-received.mp4',
    icon: CheckCircle2,
  },
  {
    key: 'COOKING_FOOD',
    orderStatus: 'preparing',
    label: 'Cooking Food',
    description: 'Chef is preparing your dishes fresh',
    videoSrc: '/assets/videos/cooking-food.mp4',
    icon: ChefHat,
  },
  {
    key: 'READY_TO_SERVE',
    orderStatus: 'ready',
    label: 'Ready to Serve',
    description: 'Plated and ready for pickup',
    videoSrc: '/assets/videos/ready-to-serve.mp4',
    icon: Bell,
  },
  {
    key: 'SERVED',
    orderStatus: 'served',
    label: 'Served',
    description: 'Served at dining table',
    videoSrc: '/assets/videos/served.mp4',
    icon: Utensils,
  },
];

export function mapOrderStatusToStage(status: OrderStatus): TrackerStageKey {
  switch (status) {
    case 'preparing':
      return 'COOKING_FOOD';
    case 'ready':
      return 'READY_TO_SERVE';
    case 'served':
    case 'done':
      return 'SERVED';
    case 'received':
    default:
      return 'ORDER_RECEIVED';
  }
}

interface LiveOrderTrackerProps {
  /** Live order status from backend; when it changes, the tracker syncs automatically. */
  status?: OrderStatus;
  /** Optional ticket or order label shown on the Order Received stage. */
  ticketLabel?: string;
  /** Show chef/demo control buttons to test stage transitions immediately. */
  showDemoControls?: boolean;
}

export default function LiveOrderTracker({
  status = 'received',
  ticketLabel = 'Ticket #2048',
  showDemoControls = true,
}: LiveOrderTrackerProps) {
  const [activeStageKey, setActiveStageKey] = useState<TrackerStageKey>(() =>
    mapOrderStatusToStage(status)
  );

  // Sync with live backend status updates whenever `status` prop changes
  useEffect(() => {
    setActiveStageKey(mapOrderStatusToStage(status));
  }, [status]);

  const currentIndex = Math.max(
    0,
    TRACKER_STAGES.findIndex((s) => s.key === activeStageKey)
  );
  const currentStage = TRACKER_STAGES[currentIndex];
  const progressPercent = (currentIndex / (TRACKER_STAGES.length - 1)) * 100;

  const handleNextStage = () => {
    const nextIndex = (currentIndex + 1) % TRACKER_STAGES.length;
    setActiveStageKey(TRACKER_STAGES[nextIndex].key);
  };

  return (
    <div className="relative rounded-3xl bg-white/95 dark:bg-zinc-900/95 border border-amber-200/60 dark:border-zinc-800 shadow-xl shadow-amber-500/10 dark:shadow-black/40 p-5 sm:p-7 overflow-hidden">
      {/* Subtle warm ambient glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 -left-24 w-72 h-72 rounded-full bg-amber-400/15 dark:bg-amber-500/10 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-24 -right-24 w-72 h-72 rounded-full bg-brand-500/15 dark:bg-brand-500/10 blur-3xl"
      />

      {/* Responsive 2-column layout on >= 768px (md), stacked vertically on mobile (< 768px) */}
      <div className="relative flex flex-col md:flex-row items-center md:items-stretch gap-6 md:gap-8">
        {/* Left / Top: Portrait 9:16 Video Frame */}
        <div className="w-full md:w-auto flex justify-center shrink-0">
          <div
            className="relative rounded-2xl overflow-hidden bg-zinc-950 ring-1 ring-amber-400/30 shadow-2xl shadow-amber-500/20"
            style={{
              aspectRatio: '9 / 16',
              maxHeight: '70vh',
              width: 'auto',
              height: 'min(70vh, 520px)',
            }}
          >
            <AnimatePresence mode="wait">
              <motion.video
                key={currentStage.videoSrc}
                src={currentStage.videoSrc}
                autoPlay
                loop
                muted
                playsInline
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.35 }}
                className="w-full h-full object-cover"
              />
            </AnimatePresence>

            {/* Subtle bottom gradient + live stage pill */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/70 via-black/25 to-transparent" />
            <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/60 backdrop-blur-md text-xs font-medium text-amber-200 border border-white/15">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                {currentStage.label}
              </span>
              <span className="text-[11px] font-mono text-white/80 bg-black/50 backdrop-blur-md px-2 py-0.5 rounded-full">
                {currentIndex + 1} / {TRACKER_STAGES.length}
              </span>
            </div>
          </div>
        </div>

        {/* Right / Bottom: Order Status Details + 4-Step Progress Bar + Chef/Demo Controls */}
        <div className="flex-1 w-full flex flex-col justify-between gap-6 py-1">
          {/* Active Stage Header */}
          <div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 text-xs font-semibold mb-3">
              <Sparkles className="w-3.5 h-3.5" />
              Live Kitchen Tracker
            </div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-zinc-900 dark:text-white">
              {currentStage.label}
            </h2>
            <p className="text-sm sm:text-base text-zinc-500 dark:text-zinc-400 mt-1">
              {currentStage.key === 'ORDER_RECEIVED'
                ? ticketLabel
                : currentStage.description}
            </p>
          </div>

          {/* 4-Step Progress Bar */}
          <div className="py-2">
            <div className="relative">
              {/* Background track */}
              <div className="absolute top-6 left-6 right-6 h-1 bg-zinc-200 dark:bg-zinc-800 rounded-full" />
              {/* Animated active track */}
              <motion.div
                className="absolute top-6 left-6 h-1 bg-gradient-to-r from-amber-400 to-brand-600 rounded-full"
                initial={false}
                animate={{
                  width: `calc((100% - 3rem) * ${progressPercent / 100})`,
                }}
                transition={{ duration: 0.45, ease: 'easeInOut' }}
              />

              <div className="relative flex justify-between">
                {TRACKER_STAGES.map((stage, i) => {
                  const done = i <= currentIndex;
                  const active = i === currentIndex;
                  const Icon = stage.icon;
                  return (
                    <button
                      key={stage.key}
                      type="button"
                      onClick={() => setActiveStageKey(stage.key)}
                      className="flex flex-col items-center gap-2 z-10 group focus:outline-none"
                      title={`Preview ${stage.label}`}
                    >
                      <motion.div
                        animate={{ scale: active ? 1.15 : 1 }}
                        transition={{ type: 'spring', stiffness: 320, damping: 22 }}
                        className={`w-12 h-12 rounded-full flex items-center justify-center border-2 transition-colors ${
                          done
                            ? 'bg-brand-500 border-brand-500 text-white shadow-md shadow-brand-500/25'
                            : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-700 text-zinc-400 group-hover:border-brand-400'
                        } ${active ? 'ring-4 ring-brand-500/20' : ''}`}
                      >
                        <Icon className="w-5 h-5" />
                      </motion.div>
                      <span
                        className={`text-xs font-medium text-center max-w-[5.5rem] leading-tight ${
                          done
                            ? 'text-zinc-900 dark:text-white'
                            : 'text-zinc-400 dark:text-zinc-500'
                        }`}
                      >
                        {stage.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Chef / Demo Controls */}
          {showDemoControls && (
            <div className="rounded-2xl bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200/80 dark:border-zinc-700/60 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Chef / Demo Controls
                </span>
                <button
                  type="button"
                  onClick={handleNextStage}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-brand-500 to-brand-600 text-white text-xs font-semibold shadow-sm shadow-brand-500/30 hover:brightness-110 active:scale-95 transition"
                >
                  Next Stage
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {TRACKER_STAGES.map((stage) => {
                  const isActive = stage.key === activeStageKey;
                  return (
                    <button
                      key={stage.key}
                      type="button"
                      onClick={() => setActiveStageKey(stage.key)}
                      className={`px-2.5 py-2 rounded-xl text-xs font-medium border transition text-center ${
                        isActive
                          ? 'bg-brand-500/15 border-brand-500 text-brand-600 dark:text-brand-400 font-semibold'
                          : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-brand-400'
                      }`}
                    >
                      {stage.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
