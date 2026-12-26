/**
 * 지원 언어 표. 언어를 더할 때는 여기 한 줄과 locales/ui·locales/core의 사전 파일 하나씩을 더한다.
 * code는 설정·<html lang>에 쓰고, bcp47은 날짜·수 표기(Intl)에, fallback은 사전에 글이 없을 때 볼 다음 언어다
 */
export const LANGUAGES = [
  { code: 'ko', nativeName: '한국어', bcp47: 'ko-KR', fallback: null },
  { code: 'en', nativeName: 'English', bcp47: 'en-US', fallback: 'ko' },
  { code: 'ja', nativeName: '日本語', bcp47: 'ja-JP', fallback: 'en' },
  { code: 'zh-CN', nativeName: '简体中文', bcp47: 'zh-CN', fallback: 'en' },
  { code: 'zh-TW', nativeName: '繁體中文', bcp47: 'zh-TW', fallback: 'en' },
  { code: 'es', nativeName: 'Español', bcp47: 'es-ES', fallback: 'en' },
  { code: 'vi', nativeName: 'Tiếng Việt', bcp47: 'vi-VN', fallback: 'en' },
  { code: 'fr', nativeName: 'Français', bcp47: 'fr-FR', fallback: 'en' },
  { code: 'de', nativeName: 'Deutsch', bcp47: 'de-DE', fallback: 'en' },
  { code: 'pt-BR', nativeName: 'Português (Brasil)', bcp47: 'pt-BR', fallback: 'en' },
  { code: 'id', nativeName: 'Bahasa Indonesia', bcp47: 'id-ID', fallback: 'en' },
] as const;

export type Language = typeof LANGUAGES[number]['code'];
export const LANGUAGE_CODES: readonly Language[] = LANGUAGES.map(l => l.code);

const info = (lang: Language) => LANGUAGES.find(l => l.code === lang)!;
export const isLanguage = (v: unknown): v is Language => (LANGUAGE_CODES as readonly unknown[]).includes(v);
/** 저장된 설정의 언어. 언어 설정이 생기기 전 파일에는 값이 없으므로 모르는 값은 한국어로 본다 */
export const parseLanguage = (v: unknown): Language => (isLanguage(v) ? v : 'ko');
export const localeOf = (lang: Language): string => info(lang).bcp47;

/** 첫 실행에 쓸 언어. 운영체제 지역 코드(ko-KR, zh-Hant-HK 등)에서 고르고, 지원하지 않으면 영어 */
export function detectLanguage(osLocale: string | undefined): Language {
  const [base = '', ...rest] = (osLocale ?? '').toLowerCase().split(/[-_]/);
  if (base === 'zh') {
    if (rest.includes('hans')) return 'zh-CN';
    return rest.some(r => ['hant', 'tw', 'hk', 'mo'].includes(r)) ? 'zh-TW' : 'zh-CN';
  }
  const lang = base === 'in' ? 'id' : base; // 인도네시아어의 옛 코드
  return LANGUAGE_CODES.find(c => c.split('-')[0]!.toLowerCase() === lang) ?? 'en';
}

export function fallbackChain(lang: Language): Language[] {
  const out: Language[] = [];
  for (let l: Language | null = lang; l; l = info(l).fallback) out.push(l);
  return out;
}

/** 문장 안의 {이름} 자리에 값을 넣는다. 모르는 자리는 그대로 둔다 */
export const fill = (s: string, vars?: Record<string, string | number>): string =>
  (vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s);

let current: Language = 'ko';
/** 지금 화면 언어. 메인과 렌더러는 다른 프로세스라 각자 설정을 읽은 뒤 부른다 */
export function setLanguage(lang: Language): void { current = lang; }
export const language = (): Language => current;
/** toLocaleString 등에 쓰는 지역 코드 */
export const locale = (): string => localeOf(current);
