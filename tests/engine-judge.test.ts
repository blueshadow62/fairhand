import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseKey } from '../src/core/key.js';
import { fromJudgeOutput, judgePage, judgeRequest, judgeSchema, placeAnswers } from '../src/engine/judge.js';
import { JUDGE_RULES, loadRules } from '../src/engine/rules.js';
import { EngineError, type RawResult, type StructuredProvider, type StructuredRequest } from '../src/engine/provider.js';
import type { AnswerKey, Transcript } from '../src/core/types.js';

const key = parseKey(readFileSync(new URL('../../tests/fixtures/세트샘플/정답표.json', import.meta.url), 'utf-8'));
const t: Transcript = { page: 2, 학년: 3, 반: 1, 번호: 2, 이름: null, 식별확신: '확실', 정량: { '1-1': { 답: '은영이', 판정: 'X' }, '3-1': { 답: '', 판정: '빈칸' } }, 정성: { E1: { 응답: false, 답: '' } }, 비고: ['기존'] };
const judge = await loadRules(JUDGE_RULES);
const fixed = (output: unknown): StructuredProvider & { calls: StructuredRequest[] } => {
  const calls: StructuredRequest[] = [];
  return { id: 'api', calls, async complete(req): Promise<RawResult> { calls.push(req); return { output: typeof output === 'function' ? (output as (n: number) => unknown)(calls.length) : output, model: 'm' }; } };
};
const signal = new AbortController().signal;

test('judgeSchema·judgeRequest: 그림 없이 전사 글만, 학년·반·번호·이름·정성 답은 보내지 않는다', () => {
  const s = judgeSchema(key) as any;
  assert.deepEqual(s.properties.quant.items.properties.id.enum, ['1-1', '3-1']);
  assert.deepEqual(s.properties.quant.items.required, ['id', 'answer', 'verdict']);
  assert.deepEqual(s.required, ['quant', 'notes']);
  const named: Transcript = { ...t, 이름: '박가상', 학년: 3, 반: 7, 번호: 29, 정성: { E1: { 응답: true, 답: '확장 답 비밀글' } } };
  const r = judgeRequest({ ...key, 대상: { 학년: 3, 반: [7], 인원: { '7': 30 } }, 이름가림: { x: 0, y: 0, w: 0.1, h: 0.1 } }, judge, named);
  assert.equal(r.imageJpegBase64, undefined);
  assert.equal(r.images, undefined);
  assert.deepEqual(JSON.parse(r.user), { quant: [{ id: '1-1', answer: '은영이' }, { id: '3-1', answer: '' }] });
  for (const bad of ['박가상', '확장 답 비밀글', '# 대상', '# 이름 칸 가림', '학년은', '7반', '번호 1~']) assert.ok(!`${r.system}\n${r.user}`.includes(bad), bad);
  assert.ok(r.system.startsWith('# 채점 규칙 (judge-v1)'));
  for (const need of ['# 채점 규칙(이 세트)', '# 정답표', '"정답": "가나"', '"허용": [']) assert.ok(r.system.includes(need), need);
  assert.equal(r.effort, 'medium');
});

test('fromJudgeOutput: 단위 빠짐·중복·이상한 값은 invalid-output, 답과 비고도 읽는다', () => {
  assert.throws(() => fromJudgeOutput({ quant: [{ id: '1-1', verdict: 'O' }, { id: '1-1', verdict: 'X' }, { id: '3-1', verdict: 'X' }] }, key), (e: unknown) => e instanceof EngineError && e.kind === 'invalid-output');
  assert.deepEqual(fromJudgeOutput({ quant: [{ id: '1-1', verdict: 'O', answer: '가' }, { id: '3-1', verdict: '빈칸' }], notes: ['3-1 판독 불가로 정하지 못함', ' '] }, key),
    { 판정: { '1-1': 'O', '3-1': '빈칸' }, 답: { '1-1': '가', '3-1': undefined }, 비고: ['3-1 판독 불가로 정하지 못함'] });
  assert.throws(() => fromJudgeOutput({ quant: [{ id: '1-1', verdict: 'O' }] }, key), (e: unknown) => e instanceof EngineError && e.kind === 'invalid-output');
  assert.throws(() => fromJudgeOutput({ quant: [{ id: '1-1', verdict: 'ㅇ' }, { id: '3-1', verdict: 'X' }] }, key), (e: unknown) => e instanceof EngineError && e.kind === 'invalid-output');
  assert.throws(() => fromJudgeOutput({ quant: [{ id: '1-1', verdict: '미채점' }, { id: '3-1', verdict: 'X' }] }, key), (e: unknown) => e instanceof EngineError && e.kind === 'invalid-output'); // 모델은 미채점을 낼 수 없다
});

test('judgePage: 판정만 바꾸고 답은 그대로, 빈 답은 빈칸 유지, 비고에 근거', async () => {
  const p = fixed({ quant: [{ id: '1-1', verdict: 'O' }, { id: '3-1', verdict: 'X' }] });
  const r = await judgePage(p, key, judge, t, signal);
  assert.equal(r.transcript.정량['1-1']!.판정, 'O');
  assert.equal(r.transcript.정량['1-1']!.답, '은영이');
  assert.equal(r.transcript.정량['3-1']!.판정, '빈칸');
  assert.deepEqual(r.changes.map(c => [c.단위, c.이전, c.이후]), [['1-1', 'X', 'O']]);
  assert.deepEqual(r.transcript.비고, ['기존', '모델 재판정: 1-1 X→O']);
  const again = await judgePage(p, key, judge, r.transcript, signal);
  assert.equal(again.transcript, r.transcript); // 바뀜 없으면 받은 전사 그대로
});

test('judgePage: 선생님 사례와 정답 글자 일치는 모델 판정보다 우선한다', async () => {
  const p = fixed({ quant: [{ id: '1-1', verdict: 'O' }, { id: '3-1', verdict: 'X' }] });
  const withCase = { ...key, 사례: [{ 단위: '1-1', 답: '은영이', 판정: 'X' as const, 일시: '2026-11-06', 출처: '검토' }] };
  const r = await judgePage(p, withCase, judge, t, signal);
  assert.equal(r.transcript.정량['1-1']!.판정, 'X'); // 모델은 O라 했지만 사례 X가 남는다
  assert.deepEqual(r.changes, []);
  const exact: Transcript = { ...t, 정량: { ...t.정량, '1-1': { 답: '가나', 판정: 'X' } } }; // 픽스처 정답표의 1-1 정답은 '가나'
  const r2 = await judgePage(fixed({ quant: [{ id: '1-1', verdict: 'X' }, { id: '3-1', verdict: 'X' }] }), key, judge, exact, signal);
  assert.equal(r2.transcript.정량['1-1']!.판정, 'O'); // 정답과 글자가 같으면 모델이 X라 해도 O
  assert.deepEqual(r2.changes.map(c => [c.단위, c.이후, c.근거]), [['1-1', 'O', '정답']]);
  assert.ok(r2.transcript.비고.includes('모델 재판정: 1-1 X→O (정답)'));
});

test('judgePage(미채점만): 미채점 단위만 정하고, 미채점에서 정한 것은 비고에 적지 않고, 2단계를 거친 표시를 단다', async () => {
  const info = { 엔진: 'cli' as const, 모델: 'm', effort: 'high', 규칙: 'transcribe-v2', 일시: 'x' };
  const tr: Transcript = { ...t, 정량: { '1-1': { 답: '은영이', 판정: '미채점' }, '3-1': { 답: '아무 글', 판정: 'X' } }, 전사정보: info };
  const p = fixed({ quant: [{ id: '1-1', answer: '은영이', verdict: 'O' }, { id: '3-1', answer: '아무 글', verdict: 'O' }], notes: ['1-1 글씨가 흐림'] });
  const r = await judgePage(p, key, judge, tr, signal, undefined, { 미채점만: true });
  assert.deepEqual([r.transcript.정량['1-1']!.판정, r.transcript.정량['3-1']!.판정], ['O', 'X']); // 이미 정해진 3-1은 그대로
  assert.deepEqual(r.changes.map(c => `${c.단위} ${c.이전}→${c.이후}`), ['1-1 미채점→O']);
  assert.deepEqual(r.transcript.비고, ['기존', 'AI 채점 비고: 1-1 글씨가 흐림']);
  assert.equal(r.transcript.전사정보?.규칙, 'transcribe-v2');
  assert.equal(r.transcript.전사정보?.채점, 'judge-v1');
  // 다시 채점하면 앞의 비고를 바꿔 쓴다
  const again = await judgePage(fixed({ quant: [{ id: '1-1', answer: '은영이', verdict: 'O' }, { id: '3-1', answer: '아무 글', verdict: 'O' }], notes: [] }), key, judge, { ...r.transcript, 정량: { ...r.transcript.정량, '1-1': { 답: '은영이', 판정: '미채점' } } }, signal, undefined, { 미채점만: true });
  assert.deepEqual(again.transcript.비고, ['기존']);
});

// ── 요소형: 2단계가 답의 자리를 옮긴다. 글자는 바꾸지 못하고, 위치는 답과 함께 간다 ──
const elementKey: AnswerKey = { ...key, 정량: [
  { id: '5-1', 문항: 5, 설명: '요소 1', 정답: '사과', 유형: '요소형', 배점: 2 },
  { id: '5-2', 문항: 5, 설명: '요소 2', 정답: '배', 유형: '요소형' },
  { id: '5-3', 문항: 5, 설명: '요소 3', 정답: '귤', 유형: '요소형' },
] };
const written: Transcript = { ...t, 정량: { '5-1': { 답: '배', 판정: '미채점', 위치: 0.5 }, '5-2': { 답: '사과야', 판정: '미채점', 위치: 0.4 }, '5-3': { 답: '', 판정: '빈칸' } } };

test('placeAnswers: 요소형 답 묶음이 같은 글들의 자리바꿈일 때만 받고, 위치는 답과 함께 옮긴다', () => {
  const moved = placeAnswers(elementKey, written, { '5-1': '사과야', '5-2': '배', '5-3': '' });
  assert.deepEqual(moved['5-1'], { 답: '사과야', 판정: '미채점', 위치: 0.4 });
  assert.deepEqual(moved['5-2'], { 답: '배', 판정: '미채점', 위치: 0.5 });
  assert.deepEqual(moved['5-3'], { 답: '', 판정: '빈칸' });
  for (const bad of [{ '5-1': '사과', '5-2': '배', '5-3': '' }, { '5-1': '사과야', '5-2': '배', '5-3': '배' }, { '5-1': '사과야 배', '5-2': '', '5-3': '' }, { '5-1': '사과야', '5-2': '배' }])
    assert.throws(() => placeAnswers(elementKey, written, bad), (e: unknown) => e instanceof EngineError && e.kind === 'invalid-output', JSON.stringify(bad));
});

test('judgePage: 요소형은 옮긴 자리로 판정하고(배점이 다른 요소), 글자를 바꾼 출력은 한 번 다시 묻는다', async () => {
  const good = { quant: [{ id: '5-1', answer: '사과야', verdict: 'O' }, { id: '5-2', answer: '배', verdict: 'O' }, { id: '5-3', answer: '', verdict: '빈칸' }], notes: [] };
  const typo = { quant: [{ id: '5-1', answer: '사과', verdict: 'O' }, { id: '5-2', answer: '배', verdict: 'O' }, { id: '5-3', answer: '', verdict: '빈칸' }], notes: [] };
  const p = fixed((n: number) => (n === 1 ? typo : good));
  const r = await judgePage(p, elementKey, judge, written, signal, undefined, { 미채점만: true });
  assert.equal(p.calls.length, 2);
  assert.deepEqual(Object.fromEntries(Object.entries(r.transcript.정량).map(([id, v]) => [id, [v.답, v.판정]])), { '5-1': ['사과야', 'O'], '5-2': ['배', 'O'], '5-3': ['', '빈칸'] });
  assert.deepEqual(r.답바뀜.sort(), ['5-1', '5-2']);
  assert.equal(r.transcript.정량['5-1']!.위치, 0.4);
  await assert.rejects(judgePage(fixed(typo), elementKey, judge, written, signal), (e: unknown) => e instanceof EngineError && e.kind === 'invalid-output');
});

// ── 논술형: 2단계가 글에서 그 요소의 부분을 뽑는다. 그 글에 그대로 있어야 한다(공백 차이만 허용) ──
const essayKey: AnswerKey = { ...key, 정량: [
  { id: '9-1', 문항: 9, 설명: '인용 1', 정답: '배움은 삶이다', 유형: '논술형', 종류: '인용' },
  { id: '9-2', 문항: 9, 설명: '용어 1', 정답: '비계', 유형: '논술형', 종류: '용어' },
] };
const essayT: Transcript = { ...t, 정량: { '9-1': { 답: '', 판정: '미채점' }, '9-2': { 답: '', 판정: '미채점' } }, 논술글: { '9': '나는 배움은\n삶이다 라고 생각한다. 교사는 도움을 준다.' } };

test('judgePage: 논술형은 글 전체를 보내고, 뽑은 부분이 글에 있어야 받는다(공백만 달라도 된다)', async () => {
  const p = fixed({ quant: [{ id: '9-1', answer: '배움은 삶이다', verdict: 'O' }, { id: '9-2', answer: '', verdict: 'X' }], notes: [] });
  const r = await judgePage(p, essayKey, judge, essayT, signal, undefined, { 미채점만: true });
  assert.deepEqual(JSON.parse(p.calls[0]!.user).essays, [{ question: '9', text: essayT.논술글!['9'] }]);
  assert.ok(p.calls[0]!.system.includes('# 논술형 문항'));
  assert.deepEqual([r.transcript.정량['9-1'], r.transcript.정량['9-2']], [{ 답: '배움은 삶이다', 판정: 'O' }, { 답: '', 판정: 'X' }]);
  const made = fixed({ quant: [{ id: '9-1', answer: '배움은 곧 삶이다', verdict: 'O' }, { id: '9-2', answer: '', verdict: 'X' }], notes: [] });
  await assert.rejects(judgePage(made, essayKey, judge, essayT, signal), (e: unknown) => e instanceof EngineError && e.kind === 'invalid-output');
  assert.equal(made.calls.length, 2);
  // 글 전체를 받기 전에 전사한 장: 받은 답 그대로 두고 판정만
  const old: Transcript = { ...t, 정량: { '9-1': { 답: '배움은 삶이다', 판정: 'X' }, '9-2': { 답: '', 판정: 'X' } } };
  const r3 = await judgePage(fixed({ quant: [{ id: '9-1', answer: '딴 글', verdict: 'O' }, { id: '9-2', answer: '', verdict: 'X' }], notes: [] }), essayKey, judge, old, signal);
  assert.equal(r3.transcript.정량['9-1']!.답, '배움은 삶이다');
});
