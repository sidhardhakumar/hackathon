import { useSearchParams } from 'react-router-dom';
import { getOrderAccessToken } from '@/lib/crypto';
import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronDown, MessageSquare, Send, Star, HelpCircle, Mail, Phone } from 'lucide-react';
import { useToast } from '@/context/ToastContext';
import { supabase } from '@/lib/supabase';
import { useLanguage } from '@/context/LanguageContext';

const faqs = [
  { q: 'How do I place an order?', a: 'Scan the QR code on your table, fill in your details, browse the menu, add items to your cart, and click "Place Order." Your order goes straight to the kitchen.' },
  { q: 'How do I track my order?', a: 'After placing your order, you\'ll be taken to a real-time tracking page. You\'ll see the status change from Received → Preparing → Ready → Served.' },
  { q: 'What payment methods do you accept?', a: 'We accept Razorpay, UPI, Google Pay, PhonePe, Paytm, debit/credit cards, and cash. Pay our staff after your meal is served.' },
  { q: 'Can I customize my order?', a: 'Yes! Add special instructions in the cart before placing your order (e.g., less spicy, no onion, extra chutney).' },
  { q: 'How is the bill generated?', a: 'Once your order is served, open your bill from the tracking page. You\'ll get a detailed invoice with GST that you can print or download, and our staff will confirm your payment.' },
  { q: 'Is the table automatically freed after payment?', a: 'Staff release the table after the order is served and fully paid.' },
];

export default function Help() {
  const { notify } = useToast();
  const { t } = useLanguage();
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [formType, setFormType] = useState<'feedback' | 'complaint'>('feedback');
  const [params] = useSearchParams();
  const orderId = params.get('order') ?? localStorage.getItem('lastOrderId');
  const accessToken = orderId ? getOrderAccessToken(orderId) : null;
  const [feedback, setFeedback] = useState<{ comment: string; admin_reply: string | null } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!orderId || !accessToken) return;
    let cancelled = false;
    void supabase.rpc('get_my_feedback', { p_order_id: orderId, p_token: accessToken })
      .then(({ data, error }) => { if (!cancelled && !error) setFeedback(data); });
    return () => { cancelled = true; };
  }, [orderId, accessToken]);
  const [message, setMessage] = useState('');
  const [rating, setRating] = useState(5);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMsg, setChatMsg] = useState('');
  const [chatLog, setChatLog] = useState<{ from: 'bot' | 'user'; text: string }[]>([
    { from: 'bot', text: 'Hi! How can I help you today?' },
  ]);

  const submitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orderId || !accessToken || submitting) return;
    setSubmitting(true);
    try {
      const { error } = await supabase.rpc('submit_feedback', {
        p_order_id: orderId, p_token: accessToken, p_rating: rating,
        p_comment: message.trim(), p_kind: formType === 'complaint' ? 'Complaint' : 'Feedback',
      });
      if (error) throw error;
      setFeedback({ comment: message.trim(), admin_reply: null });
      notify(t('feedback_saved'), 'success');
    } catch {
      notify(t('feedback_error'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const sendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatMsg.trim()) return;
    setChatLog((prev) => [...prev, { from: 'user', text: chatMsg }]);
    setChatMsg('');
    setTimeout(() => {
      setChatLog((prev) => [...prev, {
        from: 'bot',
        text: 'Thanks for reaching out! Our team will get back to you shortly. For urgent help, call +91 81431 08469.',
      }]);
    }, 800);
  };

  return (
    <div className="pt-20 min-h-screen">
      <div className="max-w-4xl mx-auto px-4 py-8">
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="text-center mb-10">
          <HelpCircle className="w-12 h-12 text-brand-500 mx-auto mb-3" />
          <h1 className="font-display text-3xl font-bold text-zinc-900 dark:text-white">{t('help_title')}</h1>
          <p className="text-zinc-500 dark:text-zinc-400 mt-2">{t('help_sub')}</p>
        </motion.div>

        {/* FAQs */}
        <div className="mb-10">
          <h2 className="font-display text-xl font-bold text-zinc-900 dark:text-white mb-4">{t('help_faqs')}</h2>
          <div className="space-y-2">
            {faqs.map((faq, i) => (
              <div key={i} className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
                <button
                  onClick={() => setOpenFaq(openFaq === i ? null : i)}
                  className="w-full flex items-center justify-between p-4 text-left"
                >
                  <span className="font-medium text-zinc-900 dark:text-white text-sm">{faq.q}</span>
                  <ChevronDown className={`w-4 h-4 text-zinc-400 transition-transform ${openFaq === i ? 'rotate-180' : ''}`} />
                </button>
                <AnimatePresence>
                  {openFaq === i && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="overflow-hidden"
                    >
                      <p className="px-4 pb-4 text-sm text-zinc-600 dark:text-zinc-400">{faq.a}</p>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            ))}
          </div>
        </div>

        {/* Feedback / Complaint form */}
        <div className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800 mb-6">
          <div className="flex gap-2 mb-4">
            {(['feedback', 'complaint'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setFormType(t)}
                className={`px-4 py-1.5 rounded-lg text-sm font-medium capitalize transition ${
                  formType === t ? 'bg-brand-500 text-white' : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
          {!accessToken ? <p>{t('feedback_paid_required')}</p> : feedback ? (
            <div className="space-y-2">
              <p className="break-words">{feedback.comment}</p>
              {feedback.admin_reply && <p className="break-words"><strong>{t('feedback_reply')}</strong> {feedback.admin_reply}</p>}
            </div>
          ) : <form onSubmit={submitForm} className="space-y-3">
            <textarea
              value={message} onChange={(e) => setMessage(e.target.value)} rows={3} required maxLength={1000}
              placeholder={t(formType === 'feedback' ? 'feedback_message' : 'feedback_complaint')}
              className="w-full px-3 py-2.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none text-sm text-zinc-900 dark:text-white resize-none"
            />
            <div className="flex items-center gap-2">
              <span className="text-sm text-zinc-500">Rating:</span>
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} type="button" onClick={() => setRating(n)}>
                  <Star className={`w-5 h-5 ${n <= rating ? 'text-amber-400 fill-amber-400' : 'text-zinc-300 dark:text-zinc-700'}`} />
                </button>
              ))}
            </div>
            <button type="submit" disabled={submitting} className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-brand-500 text-white text-sm font-semibold hover:scale-105 transition">
              <Send className="w-4 h-4" /> {t('help_submit')}
            </button>
          </form>}
        </div>

        {/* Contact quick links */}
        <div className="grid sm:grid-cols-2 gap-4">
          <a href="tel:+918143108469" className="flex items-center gap-3 p-4 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 hover:scale-105 transition">
            <Phone className="w-5 h-5 text-brand-500" />
            <div>
              <p className="text-sm font-medium text-zinc-900 dark:text-white">Call us</p>
              <p className="text-xs text-zinc-400">+91 81431 08469</p>
            </div>
          </a>
          <a href="mailto:unitechsolutions@gmail.com" className="flex items-center gap-3 p-4 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 hover:scale-105 transition">
            <Mail className="w-5 h-5 text-brand-500" />
            <div>
              <p className="text-sm font-medium text-zinc-900 dark:text-white">Email us</p>
              <p className="text-xs text-zinc-400">unitechsolutions@gmail.com</p>
            </div>
          </a>
        </div>
      </div>

      {/* Floating chat */}
      <AnimatePresence>
        {chatOpen && (
          <motion.div
            initial={{ opacity: 0, y: 30, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 30, scale: 0.9 }}
            className="fixed bottom-20 right-4 sm:right-6 w-80 max-w-[calc(100vw-2rem)] bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden z-50"
          >
            <div className="bg-brand-500 text-white p-4 flex items-center gap-2">
              <MessageSquare className="w-5 h-5" />
              <span className="font-semibold text-sm">Live Chat</span>
            </div>
            <div className="h-64 overflow-y-auto p-4 space-y-2">
              {chatLog.map((m, i) => (
                <div key={i} className={`flex ${m.from === 'user' ? 'justify-end' : 'justify-start'}`}>
                  <span className={`px-3 py-2 rounded-lg text-sm max-w-[80%] ${
                    m.from === 'user' ? 'bg-brand-500 text-white' : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200'
                  }`}>
                    {m.text}
                  </span>
                </div>
              ))}
            </div>
            <form onSubmit={sendChat} className="p-3 border-t border-zinc-200 dark:border-zinc-800 flex gap-2">
              <input
                value={chatMsg} onChange={(e) => setChatMsg(e.target.value)}
                placeholder="Type a message..."
                className="flex-1 px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-sm focus:outline-none text-zinc-900 dark:text-white"
              />
              <button type="submit" disabled={submitting} className="p-2 rounded-lg bg-brand-500 text-white">
                <Send className="w-4 h-4" />
              </button>
            </form>
          </motion.div>
        )}
      </AnimatePresence>
      <button
        onClick={() => setChatOpen((o) => !o)}
        className="fixed bottom-6 right-4 sm:right-6 w-14 h-14 rounded-full bg-brand-500 text-white shadow-xl shadow-brand-500/40 flex items-center justify-center hover:scale-110 transition z-50"
      >
        <MessageSquare className="w-6 h-6" />
      </button>
    </div>
  );
}
