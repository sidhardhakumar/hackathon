import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { translate, type Lang, type TranslationKey } from '@/lib/i18n';

interface LanguageCtx {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (key: TranslationKey) => string;
  adminLang: Lang;
  setAdminLang: (l: Lang) => void;
  ta: (key: TranslationKey) => string;
}

const Ctx = createContext<LanguageCtx | null>(null);

function readStoredLang(storageKey: string): Lang {
  try {
    const val = localStorage.getItem(storageKey);
    if (val === 'en' || val === 'te' || val === 'hi') return val;
  } catch {
    // Ignore storage errors
  }
  return 'en';
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => readStoredLang('customer_lang'));
  const [adminLang, setAdminLangState] = useState<Lang>(() => readStoredLang('admin_lang'));

  useEffect(() => { document.documentElement.lang = lang; }, [lang]);

  const setLang = (l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem('customer_lang', l);
    } catch {
      // Ignore storage errors
    }
  };

  const setAdminLang = (l: Lang) => {
    setAdminLangState(l);
    try {
      localStorage.setItem('admin_lang', l);
    } catch {
      // Ignore storage errors
    }
  };

  const t = (key: TranslationKey) => translate(lang, key);
  const ta = (key: TranslationKey) => translate(adminLang, key);

  return (
    <Ctx.Provider value={{ lang, setLang, t, adminLang, setAdminLang, ta }}>
      {children}
    </Ctx.Provider>
  );
}

export function useLanguage() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useLanguage must be used within LanguageProvider');
  return ctx;
}
