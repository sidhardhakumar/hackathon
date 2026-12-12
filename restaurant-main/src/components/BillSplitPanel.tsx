import { liveCheckout } from '@/lib/razorpay';
import { useState, type FormEvent } from 'react';
import { useLanguage } from '@/context/LanguageContext';
import { formatCurrency } from '@/lib/format';

export interface SplitAllocation {
  total: number;
  paid: number;
  remaining: number;
  splits: { id: string; position: number; amount: number; paid: number; refunded: number }[];
}

interface Props {
  allocation: SplitAllocation;
  busy: boolean;
  canPay: boolean;
  onSplit: (count: number, amounts: number[] | null) => void;
  onPay: (splitId: string) => void;
}

function rupeesToPaise(input: string) {
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(input)) return 0;
  const [rupees, paise = ''] = input.split('.');
  return Number(rupees) * 100 + Number(paise.padEnd(2, '0'));
}

export default function BillSplitPanel({ allocation, busy, canPay, onSplit, onPay }: Props) {
  const { t } = useLanguage();
  const [configuring, setConfiguring] = useState(false);
  const [count, setCount] = useState(2);
  const [custom, setCustom] = useState(false);
  const [values, setValues] = useState<string[]>([]);
  const [invalid, setInvalid] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const amounts = custom
      ? Array.from({ length: count }, (_, index) => rupeesToPaise(values[index] ?? ''))
      : null;
    if (amounts && (amounts.some((amount) => amount <= 0)
      || amounts.reduce((sum, amount) => sum + amount, 0) !== allocation.total)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onSplit(count, amounts);
  };

  return (
    <section className="mt-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 p-5 print:hidden">
      <h2 className="font-semibold">{t('bill_split')}</h2>
      <p className="my-2">{t('bill_balance')} {formatCurrency(allocation.remaining / 100)}</p>
      {allocation.splits.length > 0 ? (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {allocation.splits.map((split) => (
            <li key={split.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div>
                <span>{t('bill_person')} {split.position} · {formatCurrency(split.amount / 100)}</span>
                <p className="text-sm">{t('bill_contributed')} {formatCurrency(split.paid / 100)}</p>
                {split.refunded > 0 && <p className="text-sm">{t('bill_refunded')} {formatCurrency(split.refunded / 100)}</p>}
              </div>
              {canPay && split.paid < split.amount && split.refunded === 0 && (
                <button type="button" className="btn-primary" disabled={busy} onClick={() => onPay(split.id)}>
                  {t(liveCheckout ? 'bill_pay_now_live' : 'bill_pay_now_test')}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : canPay && allocation.paid === 0 && (
        configuring ? (
          <form className="mt-3 grid gap-3" onSubmit={submit}>
            <label className="flex flex-wrap gap-2">
              {t('bill_people')}
              <select className="rounded border px-2 dark:bg-zinc-900" value={count}
                onChange={(event) => setCount(Number(event.target.value))}>
                {Array.from({ length: 11 }, (_, index) => index + 2).map((size) =>
                  <option key={size} value={size}>{size}</option>)}
              </select>
            </label>
            <label className="flex gap-2">
              {t('bill_split_method')}
              <select className="rounded border px-2 dark:bg-zinc-900" value={custom ? 'custom' : 'equal'}
                onChange={(event) => setCustom(event.target.value === 'custom')}>
                <option value="equal">{t('bill_equal_split')}</option>
                <option value="custom">{t('bill_custom_split')}</option>
              </select>
            </label>
            {custom && Array.from({ length: count }, (_, index) => (
              <label className="grid gap-1" key={index}>
                {t('bill_person')} {index + 1} (₹)
                <input className="rounded border px-2 dark:bg-zinc-900" type="text" inputMode="decimal"
                  maxLength={11} value={values[index] ?? ''} onChange={(event) => {
                    const next = values.slice();
                    next[index] = event.target.value;
                    setValues(next);
                  }} />
              </label>
            ))}
            {invalid && <p role="alert" className="text-red-600">{t('bill_split_invalid')}</p>}
            <button className="btn-primary justify-self-start" type="submit" disabled={busy}>{t('bill_save_split')}</button>
          </form>
        ) : <button type="button" className="btn-secondary" onClick={() => setConfiguring(true)}>{t('bill_setup_split')}</button>
      )}
    </section>
  );
}
