import { language, LANGUAGES, type Language } from '../shared/i18n.js';

/**
 * 규칙 파일(한국어) 뒤에 붙이는 출력 언어 지시. 한국어면 비어 있어 지금까지의 지시문과 글자 하나 다르지 않다.
 * 프로그램이 읽는 값(필드 이름·enum·id)은 한국어 그대로여야 응답 검사와 저장 파일이 깨지지 않는다
 */
export function languageDirective(lang: Language = language()): string {
  if (lang === 'ko') return '';
  const { nativeName, bcp47 } = LANGUAGES.find(l => l.code === lang)!;
  const english = new Intl.DisplayNames(['en'], { type: 'language' }).of(bcp47);
  return `

# 출력 언어 (OUTPUT LANGUAGE): ${nativeName} (${english})
이 절은 위의 다른 규칙보다 우선한다.
- Write every human-readable text value in ${english}: feedback, prompts, conditions, titles, explanations, model answers, checks, cautions and messages.
- Never translate or change JSON field names, ids, or fixed values. Values the schema limits to a list stay exactly as listed in Korean or symbols (for example 글, 빈칸형, 단답형, 문장형, 요소형, 논술형, 응답형, 상, 중, 하, 인용, 용어, 경고, 제안, O, X, 빈칸, 미채점, 확실, 추정, 불명).
- Copy quotes from the student's essay or from the source text verbatim in their original language, character for character. Do not translate or correct them.
- Text that already exists in the input (source passages, units you were not asked to change) stays in its original language.
- Where the rules above name a Korean speech style (해요체) or Korean command verbs (~하시오), use the natural equivalent in ${english}: a warm, polite classroom tone for students and the usual exam command verbs.`;
}
