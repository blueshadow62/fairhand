import { language, locale, setLanguage as setShared, type Language } from '../../shared/i18n.js';
import { DICT, tx, type TextKey } from '../../shared/text.js';

export { DICT, language, locale };
export type Key = TextKey;

/** 설정을 읽은 뒤 한 번 부른다. 그 뒤의 t()가 이 언어로 나온다 */
export function setLanguage(lang: Language): void {
  setShared(lang);
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
}

/** 화면 글 */
export const t = (key: Key, vars?: Record<string, string | number>): string => tx(language(), key, vars);
