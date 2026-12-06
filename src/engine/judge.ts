import { essayQuestions } from '../core/key.js';
import { decideTwoStep, type Change } from '../core/rejudge.js';
import { DataError, type AnswerKey, type Panjeong, type Transcript } from '../core/types.js';
import { EngineError, withRetry, type Effort, type StructuredProvider, type StructuredRequest } from './provider.js';
import { judgeSystemPrompt, type Rules } from './rules.js';
import { unitListSchema, unitsById } from './schema.js';

const TAG = '모델 재판정';
/** 2단계가 낸 notes를 비고에 적을 때 붙인다. 다시 채점하면 앞의 것을 바꿔 쓴다 */
const NOTE = 'AI 채점 비고';
const VERDICTS: Panjeong[] = ['O', 'X', '빈칸'];

/** { quant: [{ id, answer, verdict }], notes }. 빠진 단위는 fromJudgeOutput이 거절한다 */
export function judgeSchema(key: AnswerKey): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      quant: unitListSchema(key.정량.map(u => u.id), { answer: { type: 'string' }, verdict: { type: 'string', enum: VERDICTS } }),
      notes: { type: 'array', items: { type: 'string' } },
    },
    required: ['quant', 'notes'], additionalProperties: false,
  };
}

/** 그 장에 있는 논술형 문항의 글 전체(글 전체를 받기 전에 전사한 장에는 없다) */
const essaysOf = (key: AnswerKey, t: Transcript): { question: string; text: string }[] =>
  essayQuestions(key).map(String).flatMap(q => (t.논술글?.[q] !== undefined ? [{ question: q, text: t.논술글[q]! }] : []));

/** 그림 없이 전사 글과 논술형 글 전체만 보낸다. 학년·반·번호·이름·정성 답은 보내지 않는다 */
export function judgeRequest(key: AnswerKey, rules: Rules, t: Transcript, effort: Effort = 'medium'): StructuredRequest {
  const essays = essaysOf(key, t);
  const user = JSON.stringify({ quant: key.정량.map(u => ({ id: u.id, answer: t.정량[u.id]?.답 ?? '' })), ...(essays.length ? { essays } : {}) });
  return { system: judgeSystemPrompt(rules, key), user, schema: judgeSchema(key), effort };
}

/** 답: 모델이 돌려준 answer(없으면 undefined. 요소형·논술형이 아닌 단위에는 쓰지 않는다) */
export interface JudgeOutput { 판정: Record<string, Panjeong>; 답: Record<string, string | undefined>; 비고: string[] }

export function fromJudgeOutput(raw: unknown, key: AnswerKey): JudgeOutput {
  let q: Record<string, Record<string, unknown>>;
  try { q = unitsById((raw as { quant?: unknown } | null)?.quant, '채점 출력의 quant'); }
  catch (e) { if (e instanceof DataError) throw new EngineError('invalid-output', e.message); throw e; }
  const out: JudgeOutput = { 판정: {}, 답: {}, 비고: [] };
  for (const u of key.정량) {
    const v = q[u.id]?.verdict, a = q[u.id]?.answer;
    if (!VERDICTS.includes(v as Panjeong)) throw new EngineError('invalid-output', `채점 출력의 ${u.id} 판정이 없거나 잘못됨 (${String(v)})`);
    out.판정[u.id] = v as Panjeong;
    out.답[u.id] = typeof a === 'string' ? a : undefined;
  }
  const notes = (raw as { notes?: unknown } | null)?.notes;
  out.비고 = Array.isArray(notes) ? notes.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map(s => s.trim()) : [];
  return out;
}

const flat = (s: string): string => s.normalize('NFC').replace(/\s+/g, ' ').trim();
type Entry = Transcript['정량'][string];

/**
 * 모델이 돌려준 답을 검사해 단위별 새 답으로. 요소형: 같은 문항 단위들의 답 묶음이 옮기기 전과 같은 글들의 자리바꿈이어야 하고, 답 위치는 답과 함께 옮긴다
 * (요소마다 배점이 다를 수 있어 자리 그대로 판정하면 점수가 틀린다). 논술형: 글 전체를 받은 장이면 answer가 그 글의 부분이어야 한다(공백 차이만 허용).
 * 그 밖의 단위와 글 전체가 없는 논술형 단위는 원래 답 그대로. 어긋나면 invalid-output(한 번 다시 묻는다)
 */
export function placeAnswers(key: AnswerKey, t: Transcript, 답: Record<string, string | undefined>): Record<string, Entry> {
  const out: Record<string, Entry> = { ...t.정량 };
  const groups = new Map<number, string[]>();
  for (const u of key.정량) if (u.유형 === '요소형') groups.set(u.문항, [...(groups.get(u.문항) ?? []), u.id]);
  for (const [q, ids] of groups) {
    if (ids.some(id => !t.정량[id])) continue; // 단위가 빠진 손 전사는 옮기지 않는다
    const got = ids.map(id => 답[id]);
    if (got.some(a => a === undefined)) throw new EngineError('invalid-output', `채점 출력에 ${q}번 요소형 문항의 answer가 없음`);
    const sig = (xs: string[]) => xs.map(a => a.normalize('NFC')).sort().join('\u0000');
    if (sig(got as string[]) !== sig(ids.map(id => t.정량[id]!.답))) throw new EngineError('invalid-output', `채점 출력의 ${q}번 요소형 답이 옮기기 전 답들의 자리바꿈이 아님`);
    const pool = ids.map(id => t.정량[id]!), used = new Set<number>();
    ids.forEach((id, i) => {
      const k = pool.findIndex((p, j) => !used.has(j) && p.답.normalize('NFC') === got[i]!.normalize('NFC'));
      used.add(k);
      const p = pool[k]!;
      out[id] = { 답: p.답, 판정: t.정량[id]!.판정, ...(p.위치 !== undefined ? { 위치: p.위치 } : {}) };
    });
  }
  for (const u of key.정량) {
    const text = t.논술글?.[String(u.문항)], v = t.정량[u.id];
    if (u.유형 !== '논술형' || text === undefined || !v) continue;
    const a = 답[u.id];
    if (a === undefined) throw new EngineError('invalid-output', `채점 출력에 논술형 단위 ${u.id}의 answer가 없음`);
    if (flat(a) && !flat(text).includes(flat(a))) throw new EngineError('invalid-output', `채점 출력의 ${u.id} answer가 학생 글에 그대로 있지 않음`);
    out[u.id] = { ...v, 답: a.trim() };
  }
  return out;
}

/**
 * 미채점만: 미채점 단위(와 미채점 단위가 든 요소형 문항의 단위들)만 바꾼다('AI 채점'). 아니면 모든 단위('모델로 다시 판정').
 * 바꿀 단위의 판정은 프로그램 채점(빈칸·사례·정답 글자 일치·쓴 글 없는 논술형)이 정하면 그것, 아니면 모델 판정
 */
export interface JudgeOptions { 미채점만?: boolean }

/**
 * 2단계 AI 채점(judge-v1). 그림 없이 전사 글을 보내 판정과(요소형은 자리를 옮긴, 논술형은 글에서 뽑은) 답을 받는다.
 * changes: 판정이 바뀐 단위. 답바뀜: 답 글이 바뀐 단위. 바뀐 것이 없으면 받은 전사를 그대로 돌려준다
 */
export async function judgePage(provider: StructuredProvider, key: AnswerKey, rules: Rules, t: Transcript, signal: AbortSignal, effort?: Effort, opts: JudgeOptions = {})
  : Promise<{ transcript: Transcript; changes: Change[]; 답바뀜: string[]; inputTokens?: number; outputTokens?: number }> {
  const req = judgeRequest(key, rules, t, effort);
  let out: JudgeOutput, placed: Record<string, Entry>, inputTokens: number | undefined, outputTokens: number | undefined;
  for (let attempt = 1; ; attempt++) {
    const raw = await withRetry(() => provider.complete(req, signal), signal);
    if (raw.inputTokens !== undefined) inputTokens = (inputTokens ?? 0) + raw.inputTokens;
    if (raw.outputTokens !== undefined) outputTokens = (outputTokens ?? 0) + raw.outputTokens;
    try { out = fromJudgeOutput(raw.output, key); placed = placeAnswers(key, t, out.답); break; }
    catch (e) {
      // 양식은 모양만 강제하므로 값이 틀릴 수 있다: 한 번만 다시 묻는다(전사와 같게)
      if (!(e instanceof EngineError) || e.kind !== 'invalid-output' || attempt >= 2) throw e;
    }
  }
  const tokens = { inputTokens, outputTokens };
  const unjudged = new Set(key.정량.filter(u => t.정량[u.id]?.판정 === '미채점').map(u => u.id));
  const touchedQ = new Set(key.정량.filter(u => u.유형 === '요소형' && unjudged.has(u.id)).map(u => u.문항));
  const inScope = (id: string, 문항: number, 유형?: string) => !opts.미채점만 || unjudged.has(id) || (유형 === '요소형' && touchedQ.has(문항));
  const 정량 = { ...t.정량 };
  for (const u of key.정량) if (정량[u.id] && inScope(u.id, u.문항, u.유형)) 정량[u.id] = placed[u.id]!;
  const ds = decideTwoStep(key, { 정량, 논술글: t.논술글 }); // 순서 무관 묶음은 같은 장의 다른 칸을 함께 봐야 정해진다
  const changes: Change[] = [], 답바뀜: string[] = [];
  for (const u of key.정량) {
    const v = 정량[u.id], before = t.정량[u.id];
    if (!v || !before || !inScope(u.id, u.문항, u.유형)) continue;
    const d = ds[u.id] ?? null; // 빈칸·선생님 사례·정답 글자 일치는 모델보다 우선한다(전사 저장 때와 같은 규칙)
    const next = d ? d.판정 : out!.판정[u.id]!;
    if (v.답 !== before.답) 답바뀜.push(u.id);
    if (next !== before.판정) changes.push({ 단위: u.id, 이전: before.판정, 이후: next, 근거: d ? d.근거 : '모델' });
    정량[u.id] = { ...v, 판정: next };
  }
  // 미채점에서 정해진 것은 비고에 적지 않는다(장마다 모든 단위가 적혀 엑셀 비고가 넘친다). 이미 정해진 판정을 바꾼 것만 적는다
  const shown = changes.filter(c => c.이전 !== '미채점');
  const notes = out!.비고.map(n => `${NOTE}: ${n}`);
  let 비고 = [...t.비고.filter(b => !b.startsWith(`${NOTE}:`)), ...notes];
  if (shown.length) 비고 = [...비고.filter(b => !b.startsWith(`${TAG}:`)), `${TAG}: ${shown.map(c => `${c.단위} ${c.이전}→${c.이후}${c.근거 === '모델' ? '' : ` (${c.근거})`}`).join(', ')}`];
  const info = t.전사정보 && t.전사정보.채점 !== rules.버전 ? { ...t.전사정보, 채점: rules.버전 } : t.전사정보;
  if (!changes.length && !답바뀜.length && 비고.join('\n') === t.비고.join('\n') && info === t.전사정보) return { transcript: t, changes, 답바뀜, ...tokens };
  return { transcript: { ...t, 정량, 비고, ...(info ? { 전사정보: info } : {}) }, changes, 답바뀜, ...tokens };
}
