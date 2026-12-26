import { essayQuestions } from '../core/key.js';
import { decideTwoStep } from '../core/rejudge.js';
import { parseTranscript, validateTranscripts } from '../core/transcript.js';
import { DataError, pageTag, type AnswerKey, type TranscribeInfo, type Transcript } from '../core/types.js';
import { judgesInTranscribe, systemPrompt, transcribeSystemPrompt, userText, type Rules } from './rules.js';
import { fromModelOutput, transcriptSchema } from './schema.js';
import { DEFAULT_MODEL } from '../shared/ipc.js';
import { language, localeOf, type Language } from '../shared/i18n.js';
import { errorText, localizeMessage } from '../shared/messages.js';
import { tx } from '../shared/text.js';

export type EngineErrorKind = 'not-installed' | 'needs-update' | 'signed-out' | 'rate-limit' | 'overloaded' | 'network'
  | 'timeout' | 'refusal' | 'invalid-output' | 'unsafe-tools' | 'cancelled' | 'other';

export class EngineError extends Error {
  /** who: 안내 문구에 넣을 프로그램 이름(설치·로그인·업데이트·도구 오류). 기본은 Claude Code */
  constructor(public readonly kind: EngineErrorKind, message: string, public readonly resetsAt?: number, public readonly who: string = 'Claude Code') { super(message); }
}

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
/** 기본 모델(계열). CLI·API 두 경로가 같이 쓴다(프로필에 모델이 없을 때) */
export const MODEL: string = DEFAULT_MODEL;

/** 위치: 정량 단위마다 답의 세로 위치도 받는다(설정 '답 위치 받기'). 없거나 false면 지시문·양식이 위치 없이 그대로다 */
/** 지문: 1단계(transcribe-v2) 지시문에만 넣는다. 한 번에 판정하는 v1은 지문 없이 전과 같다 */
export interface TranscribeInput { imageJpegBase64: string; key: AnswerKey; rules: Rules; page: number; effort: Effort; 위치?: boolean; 지문?: string }
export interface RawResult { output: unknown; inputTokens?: number; outputTokens?: number; model: string }
/** 시스템 프롬프트 + 사용자 글(+그림) + 출력 스키마. 전사와 정답 초안이 같은 CLI/API 경로를 쓴다. */
export interface StructuredRequest { system: string; user: string; imageJpegBase64?: string; images?: string[]; schema: Record<string, unknown>; effort: Effort }
/** 요청의 그림 전부(한 장 + 여러 장), 보내는 순서대로 */
export const requestImages = (req: StructuredRequest): string[] => [...(req.imageJpegBase64 ? [req.imageJpegBase64] : []), ...(req.images ?? [])];
export interface StructuredProvider { readonly id: 'cli' | 'api' | 'codex' | 'gemini' | 'openai'; complete(req: StructuredRequest, signal: AbortSignal): Promise<RawResult> }
export interface TranscribeProvider extends StructuredProvider { transcribe(input: TranscribeInput, signal: AbortSignal): Promise<RawResult> }

/** 규칙 판에 맞는 지시문과 양식: transcribe-v1은 정답표를 보고 판정까지, 그 밖(v2)은 단위의 짜임만 보고 전사만 */
export function transcribeRequest(input: TranscribeInput): StructuredRequest {
  const opts = { 위치: input.위치 === true }; // 지시문과 양식이 같은 값을 보게 한 곳에서 정한다
  const oneStep = judgesInTranscribe(input.rules.버전);
  return { system: oneStep ? systemPrompt(input.rules, input.key, opts) : transcribeSystemPrompt(input.rules, input.key, { ...opts, 지문: input.지문 }), user: userText(input.page), imageJpegBase64: input.imageJpegBase64,
    schema: transcriptSchema(input.key, { ...opts, 전사만: !oneStep }), effort: input.effort };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * 1단계(판정을 받지 않는 규칙)의 모델 출력: 모든 정량 단위를 미채점으로 두고, 글 전체를 받는 논술형 단위의 답은 비운다(2단계가 글에서 뽑는다).
 * 모델이 판정을 덧붙였어도 쓰지 않는다
 */
function unjudged(out: unknown, key: AnswerKey): unknown {
  if (!isObj(out) || !isObj(out.정량)) return out;
  const essay = new Set(key.정량.filter(u => u.유형 === '논술형' && essayQuestions(key).includes(u.문항)).map(u => u.id));
  return { ...out, 정량: Object.fromEntries(Object.entries(out.정량).map(([id, v]) => [id, isObj(v) ? { ...v, 판정: '미채점', ...(essay.has(id) ? { 답: '' } : {}) } : v])) };
}

/** 모델 출력(이미 스키마 검증을 거쳤어도) 값을 다시 검사해 전사로 만든다. 틀리면 invalid-output. 판정을 받지 않는 규칙이면 프로그램 채점이 정하지 못한 단위는 미채점 */
export function toTranscript(raw: unknown, key: AnswerKey, page: number, info: TranscribeInfo): Transcript {
  const oneStep = judgesInTranscribe(info.규칙);
  let t: Transcript;
  try { const out = fromModelOutput(raw); t = parseTranscript(JSON.stringify(oneStep ? out : unjudged(out, key)), pageTag(page)); }
  catch (e) { throw new EngineError('invalid-output', `모델 출력이 전사 양식이 아님: ${(e as Error).message}`); }
  if (t.page !== page) throw new EngineError('invalid-output', `모델 출력의 page가 ${t.page}인데 요청한 쪽은 ${page}`);
  try { validateTranscripts(key, [t]); }
  catch (e) { if (e instanceof DataError) throw new EngineError('invalid-output', `모델 출력 검증 실패: ${e.message}`); throw e; }
  // 손으로 쓴 전사와 달리 모델 출력의 누락은 빈칸(0점)으로 세지 않고 다시 묻는다
  const missing = [...key.정량.filter(u => !t.정량[u.id]), ...key.정성.filter(u => !t.정성[u.id])].map(u => u.id);
  if (missing.length) throw new EngineError('invalid-output', `모델 출력에 단위 누락: ${missing.join(', ')}`);
  // 논술형 글 전체는 정답표의 논술형 문항 것만 둔다(채점에 쓰지 않아 빠지거나 남아도 전사를 실패로 보지 않는다)
  const { 논술글: essays, ...rest } = t;
  const questions = new Set(essayQuestions(key).map(String));
  const kept = Object.entries(essays ?? {}).filter(([q]) => questions.has(q));
  // 1단계에서는 글 전체가 논술형 단위의 유일한 내용이라, 빠진 문항은 0점으로 두지 않고 다시 묻는다
  const lost = oneStep ? [] : [...questions].filter(q => !kept.some(([k]) => k === q));
  if (lost.length) throw new EngineError('invalid-output', `모델 출력에 논술형 문항의 글(essays) 누락: ${lost.join(', ')}번`);
  // 가려 보낸 세트는 이름을 모델 출력에서 받지 않는다(답 글에서 옮겨 적었어도 버린다). 이름은 명단에서만 온다
  const out: Transcript = { ...rest, ...(kept.length ? { 논술글: Object.fromEntries(kept) } : {}), ...(key.이름가림 ? { 이름: null } : {}), 확인완료: false, 전사정보: info };
  if (oneStep) return out;
  const ds = decideTwoStep(key, out); // 빈칸·사례·정답 글자 일치·쓴 글 없는 논술형은 AI 채점 없이 정한다
  return { ...out, 정량: Object.fromEntries(Object.entries(out.정량).map(([id, v]) => [id, { ...v, 판정: ds[id]?.판정 ?? '미채점' }])) };
}

export const RETRYABLE: ReadonlySet<EngineErrorKind> = new Set(['rate-limit', 'overloaded', 'network', 'timeout']);

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((res, rej) => {
  if (signal.aborted) { rej(new EngineError('cancelled', '중단됨')); return; } // 이미 중단된 signal에는 리스너가 울리지 않는다
  const onAbort = () => { clearTimeout(t); rej(new EngineError('cancelled', '중단됨')); };
  const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); res(); }, ms);
  signal.addEventListener('abort', onAbort, { once: true });
});

/** 네트워크·과부하·한도·시간 초과는 2·4·8초 뒤 다시(최대 3회). 그 밖의 오류는 바로 던진다. */
/**
 * 재시도 가능한 오류는 waits만큼 기다렸다가 다시 한다. 시간 초과는 한 번만 다시 묻는다: 생각이 긴 장은 다시 물어도 또 넘기 쉬워,
 * 네 번 기다리면 한 장에 한 시간 가까이 쓰고 실패한다(2026-11-08, 5분 한도에서 한 장이 약 20분 뒤 실패)
 */
export async function withRetry<T>(fn: () => Promise<T>, signal: AbortSignal, waits = [2000, 4000, 8000]): Promise<T> {
  let timeouts = 0;
  for (let i = 0; ; i++) {
    if (signal.aborted) throw new EngineError('cancelled', '중단됨');
    try { return await fn(); }
    catch (e) {
      if (!(e instanceof EngineError) || !RETRYABLE.has(e.kind) || i >= waits.length) throw e;
      if (e.kind === 'timeout' && ++timeouts > 1) throw e;
      await sleep(waits[i]!, signal);
    }
  }
}

export function userFacingMessage(e: unknown, lang: Language = language()): string {
  if (!(e instanceof EngineError)) return errorText(e, lang);
  const who = e.who;
  // Gemini는 로그인이 아니라 API 키로 쓰고, 무료 등급 한도가 낮아 안내를 따로 둔다
  if (who === 'Gemini' && e.kind === 'signed-out') return tx(lang, 'eng.geminiKey');
  if (who === 'Gemini' && e.kind === 'rate-limit') return tx(lang, 'eng.geminiLimit');
  if (who === 'OpenAI' && e.kind === 'signed-out') return tx(lang, 'eng.openaiKey');
  if (who === 'OpenAI' && e.kind === 'rate-limit') return tx(lang, 'eng.openaiLimit');
  switch (e.kind) {
    case 'not-installed': return tx(lang, 'eng.notInstalled', { who });
    case 'needs-update': return tx(lang, 'eng.needsUpdate', { who });
    case 'signed-out': return tx(lang, 'eng.signedOut', { who });
    case 'rate-limit': return e.resetsAt ? tx(lang, 'eng.limitUntil', { when: new Date(e.resetsAt).toLocaleString(localeOf(lang)) }) : tx(lang, 'eng.limit');
    case 'overloaded': return tx(lang, 'eng.overloaded');
    case 'network': return tx(lang, 'eng.network');
    case 'timeout': return tx(lang, 'eng.timeout');
    case 'refusal': return tx(lang, 'eng.refusal');
    // 모델 출력 검사의 세부 문장은 개발자용이라, 옮기지 못하면 안내만 보인다
    case 'invalid-output': { const detail = localizeMessage(e.message, lang); return detail === null ? tx(lang, 'eng.invalidPlain') : tx(lang, 'eng.invalid', { detail }); }
    case 'unsafe-tools': return tx(lang, 'eng.unsafeTools', { who, detail: localizeMessage(e.message, lang) ?? e.message });
    case 'cancelled': return tx(lang, 'eng.cancelled');
    default: return errorText(e, lang);
  }
}
