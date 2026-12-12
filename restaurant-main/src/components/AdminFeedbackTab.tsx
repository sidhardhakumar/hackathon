import { useEffect, useState, type FormEvent } from 'react';
import { supabase } from '@/lib/supabase';
import { useLanguage } from '@/context/LanguageContext';

interface Feedback {
  id: string;
  comment: string;
  rating: number;
  severe: boolean;
  admin_reply: string | null;
}

export default function AdminFeedbackTab() {
  const { ta } = useLanguage();
  const [entries, setEntries] = useState<Feedback[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void supabase.rpc('get_admin_feedback').abortSignal(controller.signal).then(({ data, error }) => {
      if (controller.signal.aborted) return;
      if (error) setError(true);
      else setEntries(data as Feedback[]);
    });
    return () => controller.abort();
  }, []);

  if (error) return <p role="alert">{ta('feedback_load_error')}</p>;
  if (entries === null) return <div className="h-8 w-8 animate-spin rounded-full border-4 border-brand-500 border-t-transparent" role="status" />;
  if (!entries.length) return <p>{ta('feedback_empty')}</p>;

  return (
    <div className="grid gap-4 md:grid-cols-2">
      {entries.map((entry) => <FeedbackReply key={entry.id} entry={entry} />)}
    </div>
  );
}

function FeedbackReply({ entry }: { entry: Feedback }) {
  const { ta } = useLanguage();
  const [reply, setReply] = useState(entry.admin_reply ?? '');
  const [saved, setSaved] = useState(entry.admin_reply);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(false);
    try {
      const result = await supabase.rpc('reply_to_feedback', { p_review_id: entry.id, p_reply: reply });
      if (result.error) throw result.error;
      setSaved(reply.trim());
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="space-y-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800" onSubmit={submit}>
      <p className="font-medium">{entry.rating}/5 {entry.severe && <span className="text-red-600">{ta('feedback_severe')}</span>}</p>
      <p className="break-words">{entry.comment}</p>
      <label className="block">
        {ta('feedback_reply')}
        <textarea className="mt-1 block w-full rounded-lg border p-2 dark:bg-zinc-900" required maxLength={1000}
          value={reply} onChange={(event) => setReply(event.target.value)} />
      </label>
      {error && <p role="alert">{ta('feedback_reply_error')}</p>}
      <button type="submit" className="rounded bg-brand-600 px-3 py-2 text-white disabled:opacity-50"
        disabled={busy || reply.trim() === saved || !reply.trim()}>{ta('feedback_send_reply')}</button>
    </form>
  );
}
