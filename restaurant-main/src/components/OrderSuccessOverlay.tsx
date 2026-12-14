import { useEffect, useState } from 'react';
import { CheckCircle2, SkipForward } from 'lucide-react';

interface OrderSuccessOverlayProps {
  orderId: string | null;
  onComplete: () => void;
}

const VIDEO_SRC =
  (import.meta.env.VITE_ORDER_SUCCESS_VIDEO_URL as string | undefined) ||
  '/assets/order-success.mp4';
const POSTER_SRC = '/assets/biryani-poster.png';
const DURATION_MS = 5000;

export default function OrderSuccessOverlay({
  orderId,
  onComplete,
}: OrderSuccessOverlayProps) {
  const [videoFailed, setVideoFailed] = useState(false);

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    if (!orderId) return;
    setVideoFailed(false);

    const timer = window.setTimeout(
      () => {
        onComplete();
      },
      prefersReducedMotion ? 1500 : DURATION_MS
    );

    return () => window.clearTimeout(timer);
  }, [orderId, prefersReducedMotion, onComplete]);

  if (!orderId) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Order confirmed"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4"
    >
      <div className="relative w-full max-w-2xl overflow-hidden rounded-3xl border border-amber-500/30 bg-zinc-950 shadow-2xl">
        <div className="relative aspect-video w-full bg-black overflow-hidden">
          {!videoFailed && !prefersReducedMotion ? (
            <video
              src={VIDEO_SRC}
              poster={POSTER_SRC}
              autoPlay
              muted
              playsInline
              onError={() => setVideoFailed(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <img
              src={POSTER_SRC}
              alt="Order Confirmed"
              className="w-full h-full object-cover"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent pointer-events-none" />

          <button
            type="button"
            onClick={onComplete}
            className="absolute top-4 right-4 inline-flex items-center gap-1.5 rounded-full bg-black/60 hover:bg-black/80 px-3.5 py-1.5 text-xs font-medium text-white border border-white/20 transition"
          >
            Skip <SkipForward className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="p-6 text-center text-white">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-emerald-500/20 text-emerald-400 mb-3">
            <CheckCircle2 className="w-7 h-7" />
          </div>
          <h2 className="text-2xl font-bold tracking-tight text-amber-300">
            ORDER CONFIRMED!
          </h2>
          <p className="mt-1 text-sm text-zinc-300">
            Order ID: <span className="font-mono font-semibold text-white">{orderId}</span>
          </p>
        </div>
      </div>
    </div>
  );
}
