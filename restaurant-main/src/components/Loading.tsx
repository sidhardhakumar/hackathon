export default function Loading({ label = 'Loading...' }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 gap-4">
      <div className="relative w-16 h-16">
        <div className="absolute inset-0 rounded-full border-4 border-zinc-200 dark:border-zinc-800" />
        <div className="absolute inset-0 rounded-full border-4 border-transparent border-t-brand-500 animate-spin" />
      </div>
      <p className="text-sm text-zinc-500 dark:text-zinc-400">{label}</p>
    </div>
  );
}

export function CardSkeleton() {
  return (
    <div className="bg-white dark:bg-zinc-900 rounded-2xl overflow-hidden border border-zinc-200 dark:border-zinc-800">
      <div className="h-40 bg-zinc-200 dark:bg-zinc-800 shimmer-bg animate-shimmer" />
      <div className="p-4 space-y-3">
        <div className="h-4 w-2/3 bg-zinc-200 dark:bg-zinc-800 rounded animate-shimmer" />
        <div className="h-3 w-full bg-zinc-200 dark:bg-zinc-800 rounded animate-shimmer" />
        <div className="flex justify-between items-center">
          <div className="h-5 w-12 bg-zinc-200 dark:bg-zinc-800 rounded animate-shimmer" />
          <div className="h-8 w-16 bg-zinc-200 dark:bg-zinc-800 rounded-lg animate-shimmer" />
        </div>
      </div>
    </div>
  );
}
