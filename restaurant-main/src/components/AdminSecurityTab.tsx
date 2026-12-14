import { useCallback, useEffect, useState } from 'react';
import {
  ShieldCheck, Lock, Unlock, KeyRound, Eye, EyeOff, CheckCircle2, AlertTriangle, RefreshCw,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useToast } from '@/context/ToastContext';
import { formatCurrency, timeAgo } from '@/lib/format';
import {
  decryptEnvelopeWithPrivateKey,
  generateAdminE2EEKeypair,
  isWebCryptoAvailable,
  unlockAdminPrivateKey,
  type E2EEEnvelope,
} from '@/lib/crypto';

interface VaultRow {
  public_key_spki: string;
  encrypted_private_key: string;
  updated_at: string;
}

interface AdminCheckinRow {
  id: string;
  table_id: number;
  customer_name: string;
  mobile_masked: string | null;
  mobile_decrypted: string;
  dob_decrypted: string | null;
  e2ee_payload: E2EEEnvelope | null;
  created_at: string;
}

interface AdminTxnRow {
  id: string;
  order_id: string;
  invoice_number: string;
  amount_decrypted: string;
  method_decrypted: string;
  reference_decrypted: string | null;
  e2ee_payload: E2EEEnvelope | null;
  integrity_hmac: string;
  hmac_valid: boolean;
  created_at: string;
}

export default function AdminSecurityTab() {
  const { notify } = useToast();
  const [vault, setVault] = useState<VaultRow | null>(null);
  const [privateKey, setPrivateKey] = useState<CryptoKey | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [workingKey, setWorkingKey] = useState(false);

  const [checkins, setCheckins] = useState<AdminCheckinRow[]>([]);
  const [txns, setTxns] = useState<AdminTxnRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [revealPii, setRevealPii] = useState(false);

  const [e2eeCheckins, setE2eeCheckins] = useState<Record<string, { mobile?: string; dob?: string | null }>>({});
  const [e2eeTxns, setE2eeTxns] = useState<Record<string, { reference?: string | null; method?: string }>>({});

  const loadSecurityData = useCallback(async () => {
    setLoading(true);
    const [vaultRes, checkinsRes, txnsRes] = await Promise.all([
      supabase.rpc('get_admin_e2ee_vault'),
      supabase.rpc('get_admin_checkins', { p_limit: 50 }),
      supabase.rpc('get_admin_transactions', { p_limit: 50 }),
    ]);

    if (!vaultRes.error) {
      setVault((vaultRes.data as VaultRow | null) ?? null);
    }
    if (checkinsRes.error || txnsRes.error) {
      notify('Failed to load encrypted security records.', 'error');
    } else {
      setCheckins(Array.isArray(checkinsRes.data) ? (checkinsRes.data as AdminCheckinRow[]) : []);
      setTxns(Array.isArray(txnsRes.data) ? (txnsRes.data as AdminTxnRow[]) : []);
    }
    setLoading(false);
  }, [notify]);

  useEffect(() => {
    void loadSecurityData();
  }, [loadSecurityData]);

  // Decrypt client-side E2EE envelopes in memory whenever privateKey is unlocked
  useEffect(() => {
    if (!privateKey) {
      setE2eeCheckins({});
      setE2eeTxns({});
      return;
    }

    let cancelled = false;
    (async () => {
      const ciMap: Record<string, { mobile?: string; dob?: string | null }> = {};
      for (const c of checkins) {
        if (!c.e2ee_payload) continue;
        try {
          ciMap[c.id] = await decryptEnvelopeWithPrivateKey<{ mobile?: string; dob?: string | null }>(
            c.e2ee_payload,
            privateKey
          );
        } catch {
          // Ignore envelopes encrypted with a rotated older key
        }
      }

      const txMap: Record<string, { reference?: string | null; method?: string }> = {};
      for (const t of txns) {
        if (!t.e2ee_payload) continue;
        try {
          txMap[t.id] = await decryptEnvelopeWithPrivateKey<{ reference?: string | null; method?: string }>(
            t.e2ee_payload,
            privateKey
          );
        } catch {
          // Ignore envelopes encrypted with a rotated older key
        }
      }

      if (!cancelled) {
        setE2eeCheckins(ciMap);
        setE2eeTxns(txMap);
      }
    })();

    return () => { cancelled = true; };
  }, [privateKey, checkins, txns]);

  const handleInitializeVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isWebCryptoAvailable()) {
      notify('Web Crypto requires HTTPS or localhost.', 'error');
      return;
    }
    if (passphrase.length < 8) {
      notify('Passphrase must be at least 8 characters.', 'error');
      return;
    }

    setWorkingKey(true);
    try {
      const { publicKeySpki, encryptedPrivateKey, privateKey: unlocked } =
        await generateAdminE2EEKeypair(passphrase);
      const { error } = await supabase.rpc('set_e2ee_keypair', {
        p_public_key_spki: publicKeySpki,
        p_encrypted_private_key: encryptedPrivateKey,
      });
      if (error) throw error;
      setPrivateKey(unlocked);
      setPassphrase('');
      notify('E2EE Admin Vault initialized and unlocked.', 'success');
      await loadSecurityData();
    } catch {
      notify('Could not initialize E2EE Vault.', 'error');
    } finally {
      setWorkingKey(false);
    }
  };

  const handleUnlockVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vault) return;
    setWorkingKey(true);
    try {
      const unlocked = await unlockAdminPrivateKey(vault.encrypted_private_key, passphrase);
      setPrivateKey(unlocked);
      setPassphrase('');
      setRevealPii(true);
      notify('E2EE Vault unlocked in memory.', 'success');
    } catch {
      notify('Incorrect Vault passphrase.', 'error');
    } finally {
      setWorkingKey(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* E2EE Vault Card */}
      <div className="bg-white dark:bg-zinc-900 rounded-2xl p-6 border border-zinc-200 dark:border-zinc-800">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
          <div className="flex items-start gap-3">
            <div className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
              privateKey ? 'bg-emerald-500 text-white' : 'bg-brand-500/15 text-brand-500'
            }`}>
              {privateKey ? <Unlock className="w-5 h-5" /> : <KeyRound className="w-5 h-5" />}
            </div>
            <div>
              <h3 className="font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
                End-to-End Encryption Vault (RSA-OAEP + AES-256-GCM)
                {privateKey && (
                  <span className="px-2 py-0.5 rounded-full text-xs bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-medium">
                    Unlocked
                  </span>
                )}
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                {vault
                  ? 'Customer mobile numbers & payment details are encrypted at rest (DB AES-256) and client-side E2EE with your Admin public key.'
                  : 'Initialize an Admin E2EE keypair so browsers encrypt customer mobile numbers and payment references before leaving the client.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRevealPii((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition"
            >
              {revealPii ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              {revealPii ? 'Mask PII' : 'Reveal PII'}
            </button>
            <button
              type="button"
              onClick={() => void loadSecurityData()}
              className="p-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition"
              title="Refresh security records"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {privateKey ? (
          <div className="flex items-center justify-between bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-xl p-3">
            <span className="text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4" />
              Private key active in browser memory only (never stored on disk).
            </span>
            <button
              type="button"
              onClick={() => { setPrivateKey(null); setRevealPii(false); notify('Vault locked.', 'info'); }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-semibold"
            >
              <Lock className="w-3.5 h-3.5" /> Lock Vault
            </button>
          </div>
        ) : (
          <form onSubmit={vault ? handleUnlockVault : handleInitializeVault} className="flex flex-col sm:flex-row gap-2">
            <input
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder={vault ? 'Enter Vault passphrase to unlock E2EE...' : 'Create Vault passphrase (min 8 chars)...'}
              minLength={8}
              required
              className="flex-1 px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-transparent focus:border-brand-400 focus:outline-none text-sm text-zinc-900 dark:text-white"
            />
            <button
              type="submit"
              disabled={workingKey}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-brand-500 text-white text-sm font-semibold hover:bg-brand-600 transition disabled:opacity-50"
            >
              <KeyRound className="w-4 h-4" />
              {workingKey ? 'Working...' : vault ? 'Unlock Vault' : 'Initialize E2EE Vault'}
            </button>
          </form>
        )}
      </div>

      {/* Encrypted Payment Transactions */}
      <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div>
            <h3 className="font-semibold text-zinc-900 dark:text-white">Encrypted Payment Transactions</h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              AES-256 encrypted ledger with SHA-256 HMAC tamper detection
            </p>
          </div>
          <span className="text-xs text-zinc-400">{txns.length} recent</span>
        </div>

        {loading ? (
          <p className="text-sm text-zinc-400 p-6">Loading encrypted transactions...</p>
        ) : txns.length === 0 ? (
          <p className="text-sm text-zinc-400 p-6">No recorded payment transactions yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-zinc-50 dark:bg-zinc-950/50 text-left text-xs text-zinc-500 uppercase">
                <tr>
                  <th className="px-4 py-3 font-medium">Invoice</th>
                  <th className="px-4 py-3 font-medium">Method</th>
                  <th className="px-4 py-3 font-medium">Amount</th>
                  <th className="px-4 py-3 font-medium">Reference</th>
                  <th className="px-4 py-3 font-medium">Integrity</th>
                  <th className="px-4 py-3 font-medium">Encryption</th>
                  <th className="px-4 py-3 font-medium">Time</th>
                </tr>
              </thead>
              <tbody>
                {txns.map((t) => {
                  const e2ee = e2eeTxns[t.id];
                  const refText = e2ee?.reference ?? t.reference_decrypted;
                  return (
                    <tr key={t.id} className="border-t border-zinc-100 dark:border-zinc-800/50">
                      <td className="px-4 py-3 font-mono text-xs text-zinc-700 dark:text-zinc-200">{t.invoice_number}</td>
                      <td className="px-4 py-3 capitalize text-zinc-700 dark:text-zinc-200">
                        {revealPii ? (e2ee?.method ?? t.method_decrypted) : '••••'}
                      </td>
                      <td className="px-4 py-3 font-semibold text-zinc-900 dark:text-white">
                        {formatCurrency(Number(t.amount_decrypted))}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-zinc-500 dark:text-zinc-400">
                        {refText ? (revealPii ? refText : '••••••••') : '—'}
                      </td>
                      <td className="px-4 py-3">
                        {t.hmac_valid ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 className="w-3 h-3" /> HMAC Valid
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-rose-500/15 text-rose-600 dark:text-rose-400">
                            <AlertTriangle className="w-3 h-3" /> Tamper Alert
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-zinc-500">
                        {t.e2ee_payload ? 'E2EE + DB AES-256' : 'DB AES-256'}
                      </td>
                      <td className="px-4 py-3 text-xs text-zinc-400">{timeAgo(t.created_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Encrypted Customer Check-Ins */}
      <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div>
            <h3 className="font-semibold text-zinc-900 dark:text-white">Customer Check-Ins (Encrypted PII)</h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Mobile numbers & dates of birth are masked in storage and accessible to Admin only
            </p>
          </div>
          <span className="text-xs text-zinc-400">{checkins.length} recent</span>
        </div>

        {loading ? (
          <p className="text-sm text-zinc-400 p-6">Loading encrypted check-ins...</p>
        ) : checkins.length === 0 ? (
          <p className="text-sm text-zinc-400 p-6">No customer check-ins yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-zinc-50 dark:bg-zinc-950/50 text-left text-xs text-zinc-500 uppercase">
                <tr>
                  <th className="px-4 py-3 font-medium">Table</th>
                  <th className="px-4 py-3 font-medium">Customer</th>
                  <th className="px-4 py-3 font-medium">Mobile</th>
                  <th className="px-4 py-3 font-medium">DOB</th>
                  <th className="px-4 py-3 font-medium">Protection</th>
                  <th className="px-4 py-3 font-medium">Time</th>
                </tr>
              </thead>
              <tbody>
                {checkins.map((c) => {
                  const e2ee = e2eeCheckins[c.id];
                  const mobileDisplay = revealPii
                    ? (e2ee?.mobile ?? c.mobile_decrypted)
                    : (c.mobile_masked ?? '**********');
                  const dobVal = e2ee?.dob ?? c.dob_decrypted;
                  return (
                    <tr key={c.id} className="border-t border-zinc-100 dark:border-zinc-800/50">
                      <td className="px-4 py-3 font-medium text-zinc-900 dark:text-white">T{c.table_id}</td>
                      <td className="px-4 py-3 text-zinc-700 dark:text-zinc-200">{c.customer_name}</td>
                      <td className="px-4 py-3 font-mono text-xs text-zinc-600 dark:text-zinc-300">{mobileDisplay}</td>
                      <td className="px-4 py-3 text-xs text-zinc-500 dark:text-zinc-400">
                        {dobVal ? (revealPii ? dobVal : '••••-••-••') : '—'}
                      </td>
                      <td className="px-4 py-3 text-xs text-zinc-500">
                        {c.e2ee_payload ? 'E2EE + DB AES-256' : 'DB AES-256'}
                      </td>
                      <td className="px-4 py-3 text-xs text-zinc-400">{timeAgo(c.created_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
