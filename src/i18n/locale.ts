import { createContext, createElement, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Converter } from 'opencc-js';

export type Locale = 'zh-TW' | 'zh-CN';
export const LOCALE_KEY = 'guanwei_locale';
export const DEFAULT_LOCALE: Locale = 'zh-TW';
const toTraditional = Converter({ from: 'cn', to: 'twp' });
const toSimplified = Converter({ from: 'twp', to: 'cn' });
const HAN = /[\u3400-\u9fff\uf900-\ufaff]/;
export function hasChinese(value: string): boolean { return HAN.test(value); }

const taiwanTerms: ReadonlyArray<readonly [string, string]> = [
  ['賬號', '帳號'], ['登錄', '登入'], ['登 錄', '登 入'],
  ['檔案保存', '檔案儲存'], ['默認', '預設'], ['服務端', '伺服器端'],
  ['配置', '設定'], ['用戶', '使用者'], ['網絡', '網路'], ['數據', '資料'],
  // 台灣術數專有用詞修正（避免 OpenCC 將「干／占／丑／萬象」誤轉為「幹／佔／醜／永珍」）
  ['梅開永珍', '梅開萬象'], ['永珍', '萬象'],
  ['年幹', '年干'], ['月幹', '月干'], ['時幹', '時干'], ['藏幹', '藏干'], ['暗幹', '暗干'],
  ['起佔', '起占'], ['啟佔', '啟占'], ['佔問', '占問'], ['佔時', '占時'], ['主佔', '主占'],
  ['此佔', '此占'], ['問佔', '問占'], ['佔象', '占象'], ['自佔', '自占'], ['觀梅佔', '觀梅占'],
  ['即佔', '即占'], ['三佔', '三占'],
  ['地支醜', '地支丑'], ['支醜', '支丑'], ['醜宮', '丑宮'], ['子醜', '子丑'],
];
const simplifiedTerms: ReadonlyArray<readonly [string, string]> = [
  ['观微知着', '观微知著'], ['知着', '知著'], ['着书', '著书'], ['显着', '显著'],
];
export function translateText(value: string, locale: Locale): string {
  if (!hasChinese(value)) return value;
  if (locale === 'zh-CN') {
    let out = toSimplified(value);
    for (const [source, target] of simplifiedTerms) out = out.split(source).join(target);
    return out;
  }
  let out = toTraditional(value);
  for (const [source, target] of taiwanTerms) out = out.split(source).join(target);
  return out;
}
export function matchesChinese(value: string, query: string): boolean {
  if (!query) return true;
  return value.includes(query) || toSimplified(value).includes(toSimplified(query))
    || toTraditional(value).includes(toTraditional(query));
}
export function readLocale(): Locale {
  try { return localStorage.getItem(LOCALE_KEY) === 'zh-CN' ? 'zh-CN' : DEFAULT_LOCALE; }
  catch { return DEFAULT_LOCALE; }
}

interface LocaleContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  active: boolean;
}
// Outside the application provider, preserve the original isolated component contract.
const LocaleContext = createContext<LocaleContextValue>({ locale: 'zh-CN', setLocale: () => {}, active: false });
export function useLocale(): LocaleContextValue { return useContext(LocaleContext); }

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(readLocale);
  const value = useMemo(() => ({
    locale, active: true,
    setLocale: (next: Locale) => {
      if (next !== 'zh-TW' && next !== 'zh-CN') return;
      try { localStorage.setItem(LOCALE_KEY, next); } catch { /* session-only */ }
      setLocaleState(next);
    },
  }), [locale]);
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = translateText('观微 · 玄学问道 —— 九术参详，观微知著', locale);
    document.querySelector('meta[name="description"]')?.setAttribute('content',
      translateText('以纸墨留白为骨，融四柱八字、紫微斗数、奇门遁甲、梅花易数、六爻、大六壬、小六壬、星盘、塔罗九术于一体。观微知著，以术问道。', locale));
  }, [locale]);
  return createElement(LocaleContext.Provider, { value }, children);
}
