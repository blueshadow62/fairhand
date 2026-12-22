import { DEFAULT_MODEL, DEFAULT_OPENAI_MODEL, modelFamily, type Profile } from './ipc.js';

export interface Price { 입력: number; 출력: number }

/**
 * API 요금(백만 토큰당 달러). 전사 중 비용 추정과 설정 화면의 모델 안내가 이 표 하나를 쓴다(둘이 따로 적혀 어긋났었다).
 * 모델은 부를 때 최신 버전으로 정해지므로 버전이 아니라 계열로 적는다. 새 버전의 단가가 다르면 여기를 고친다.
 * 기준: Anthropic 가격표(2026-12-23, Opus 5.6·Sonnet 5.6), OpenAI 모델 안내(2026-11, 추론 토큰은 출력으로 과금). Gemini는 앱에 단가가 없어 두지 않는다
 */
export const PRICES: Readonly<Record<string, Price>> = {
  opus: { 입력: 4, 출력: 20 },
  sonnet: { 입력: 2, 출력: 10 },
  astra: { 입력: 10, 출력: 50 },
  sol: { 입력: 2, 출력: 10 },
};

/** 쓴 토큰만큼 청구되는 API 프로필(Anthropic·OpenAI)의 단가. 구독(Claude Code·Codex)과 단가를 모르는 Gemini·모델은 null */
export function priceOf(p: Pick<Profile, '종류' | '모델'> | undefined): Price | null {
  if (p?.종류 !== 'api' && p?.종류 !== 'openai') return null;
  return PRICES[modelFamily(p.종류, p.모델 ?? (p.종류 === 'api' ? DEFAULT_MODEL : DEFAULT_OPENAI_MODEL)) ?? ''] ?? null;
}

export const costUsd = (price: Price, inputTokens: number, outputTokens: number): number => (inputTokens * price.입력 + outputTokens * price.출력) / 1e6;

/** 설정 화면 모델 안내 글(settings.modelHelp·settings.openai.modelHelp)의 단가 자리 */
export function priceVars(): Record<string, number> {
  const v = (model: string) => PRICES[model]!;
  return {
    opusIn: v('opus').입력, opusOut: v('opus').출력, sonnetIn: v('sonnet').입력, sonnetOut: v('sonnet').출력,
    astraIn: v('astra').입력, astraOut: v('astra').출력, solIn: v('sol').입력, solOut: v('sol').출력,
  };
}
