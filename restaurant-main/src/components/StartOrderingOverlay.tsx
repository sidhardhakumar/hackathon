import { useEffect, useRef, useState } from 'react';

interface StartOrderingOverlayProps {
  visible: boolean;
  isDataReady: boolean;
  onComplete: () => void;
}

const VIDEO_SRC =
  (import.meta.env.VITE_INTRO_VIDEO_URL as string | undefined) || '/assets/biryani-intro.mp4';
const POSTER_SRC = '/assets/biryani-poster.png';
const PREP_SRC = '/assets/biryani-prep.png';
const MAX_DURATION_MS = 6000;

export default function StartOrderingOverlay({
  visible,
  isDataReady,
  onComplete,
}: StartOrderingOverlayProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  const [animDone, setAnimDone] = useState(false);
  const [fadingOut, setFadingOut] = useState(false);

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    if (!visible) {
      setAnimDone(false);
      setFadingOut(false);
      setVideoFailed(false);
      return;
    }

    if (prefersReducedMotion) {
      setAnimDone(true);
      return;
    }

    const timer = window.setTimeout(() => {
      setAnimDone(true);
    }, MAX_DURATION_MS);

    return () => window.clearTimeout(timer);
  }, [visible, prefersReducedMotion]);

  useEffect(() => {
    if (!visible || !isDataReady) return;
    if (!animDone && !videoFailed && !prefersReducedMotion) return;

    setFadingOut(true);
    const fadeTimer = window.setTimeout(() => {
      onComplete();
    }, 450);

    return () => window.clearTimeout(fadeTimer);
  }, [visible, isDataReady, animDone, videoFailed, prefersReducedMotion, onComplete]);

  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Preparing your dining experience"
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black transition-opacity duration-500 ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
        {!videoFailed && !prefersReducedMotion ? (
          <video
            ref={videoRef}
            src={VIDEO_SRC}
            poster={POSTER_SRC}
            autoPlay
            muted
            playsInline
            onEnded={() => setAnimDone(true)}
            onError={() => {
              setVideoFailed(true);
            }}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="relative w-full h-full flex items-center justify-center bg-black overflow-hidden">
            {/* Stage 1 (0-3s): Photorealistic raw ingredients falling into handi */}
            {!prefersReducedMotion && (
              <img
                src={PREP_SRC}
                alt="Raw biryani ingredients falling into copper handi"
                className="absolute inset-0 w-full h-full object-cover animate-[prepScene_6s_ease-in-out_forwards]"
              />
            )}

            {/* Stage 2 (3-6s): Steaming finished Chicken Dum Biryani reveal */}
            <img
              src={POSTER_SRC}
              alt="Chicken Dum Biryani"
              className={`absolute inset-0 w-full h-full object-cover ${
                prefersReducedMotion ? 'opacity-100' : 'opacity-0 animate-[biryaniReveal_6s_ease-out_forwards]'
              }`}
            />
          </div>
        )}

        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-black/40 pointer-events-none" />

        <div className="absolute bottom-10 left-0 right-0 px-6 text-center text-white">
          <p className="text-xs uppercase tracking-[0.25em] text-amber-300/90 mb-2">
            Unitech Restaurant
          </p>
          <h2 className="text-xl sm:text-2xl font-semibold tracking-tight">
            Preparing your table &amp; menu...
          </h2>
          <style>{`
        @keyframes prepScene {
          0% { opacity: 1; transform: scale(1.02) translateY(-1%); }
          45% { opacity: 1; transform: scale(1.06) translateY(0%); }
          65%, 100% { opacity: 0; transform: scale(1.1); }
        }
        @keyframes biryaniReveal {
          0%, 45% { opacity: 0; transform: scale(1.08); }
          65% { opacity: 1; transform: scale(1.03); }
          100% { opacity: 1; transform: scale(1); }
        }
      `}</style>
    </div>
        <style>{`
        @keyframes prepScene {
          0% { opacity: 1; transform: scale(1.02) translateY(-1%); }
          45% { opacity: 1; transform: scale(1.06) translateY(0%); }
          65%, 100% { opacity: 0; transform: scale(1.1); }
        }
        @keyframes biryaniReveal {
          0%, 45% { opacity: 0; transform: scale(1.08); }
          65% { opacity: 1; transform: scale(1.03); }
          100% { opacity: 1; transform: scale(1); }
        }
      `}</style>
    </div>
      <style>{`
        @keyframes prepScene {
          0% { opacity: 1; transform: scale(1.02) translateY(-1%); }
          45% { opacity: 1; transform: scale(1.06) translateY(0%); }
          65%, 100% { opacity: 0; transform: scale(1.1); }
        }
        @keyframes biryaniReveal {
          0%, 45% { opacity: 0; transform: scale(1.08); }
          65% { opacity: 1; transform: scale(1.03); }
          100% { opacity: 1; transform: scale(1); }
        }
      `}</style>
    </div>
  );
}
