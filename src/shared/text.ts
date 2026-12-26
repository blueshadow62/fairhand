import { fallbackChain, fill, type Language } from './i18n.js';
import { de as deCore } from './locales/core/de.js';
import { en as enCore } from './locales/core/en.js';
import { es as esCore } from './locales/core/es.js';
import { fr as frCore } from './locales/core/fr.js';
import { id as idCore } from './locales/core/id.js';
import { ja as jaCore } from './locales/core/ja.js';
import { ko as koCore, type CoreDict, type CoreKey } from './locales/core/ko.js';
import { ptBR as ptBRCore } from './locales/core/pt-BR.js';
import { vi as viCore } from './locales/core/vi.js';
import { zhCN as zhCNCore } from './locales/core/zh-CN.js';
import { zhTW as zhTWCore } from './locales/core/zh-TW.js';
import { de } from './locales/ui/de.js';
import { en } from './locales/ui/en.js';
import { es } from './locales/ui/es.js';
import { fr } from './locales/ui/fr.js';
import { id } from './locales/ui/id.js';
import { ja } from './locales/ui/ja.js';
import { ko, type Key, type UiDict } from './locales/ui/ko.js';
import { ptBR } from './locales/ui/pt-BR.js';
import { vi } from './locales/ui/vi.js';
import { zhCN } from './locales/ui/zh-CN.js';
import { zhTW } from './locales/ui/zh-TW.js';

export type { CoreKey, Key };
export type TextKey = Key | CoreKey;

/** 화면 글(ui)과 문서·엑셀·오류·학생 화면 글(core)을 합친 사전 */
export const DICT: Record<Language, UiDict & CoreDict> = {
  ko: { ...ko, ...koCore }, en: { ...en, ...enCore }, ja: { ...ja, ...jaCore }, 'zh-CN': { ...zhCN, ...zhCNCore }, 'zh-TW': { ...zhTW, ...zhTWCore },
  es: { ...es, ...esCore }, vi: { ...vi, ...viCore }, fr: { ...fr, ...frCore }, de: { ...de, ...deCore }, 'pt-BR': { ...ptBR, ...ptBRCore }, id: { ...id, ...idCore },
};

/** 언어를 정해 글을 꺼낸다. 없으면 언어 표의 fallback 차례(영어, 한국어)로 찾는다 */
export function tx(lang: Language, key: TextKey, vars?: Record<string, string | number>): string {
  for (const l of fallbackChain(lang)) { const s = DICT[l][key]; if (s) return fill(s, vars); }
  return key;
}

/** 자료에 적힌 한국어 값(유형·판정·난이도…)의 표시 글. 표에 없는 값은 그대로 보인다 */
export function label(lang: Language, group: 'unit' | 'verdict' | 'hwaksin' | 'diff' | 'stim' | 'sev', value: string): string {
  const key = `${group}.${value}`;
  return key in DICT.ko ? tx(lang, key as TextKey) : value;
}
