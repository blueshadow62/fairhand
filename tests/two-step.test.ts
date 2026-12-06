import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { pageShapes, unitMarks } from '../src/core/answer-pdf.js';
import { buildCumulative } from '../src/core/cumulative.js';
import { parseKey } from '../src/core/key.js';
import { buildRows, scoreOne } from '../src/core/score.js';
import { parseTranscript, unjudgedUnits, validateTranscripts } from '../src/core/transcript.js';
import { DataError, type AnswerKey, type Transcript } from '../src/core/types.js';
import { planUnitResults } from '../src/core/unit-results.js';
import { writeResultXlsx } from '../src/core/xlsx.js';
import { EngineError, toTranscript, transcribeRequest } from '../src/engine/provider.js';
import { judgeRequest } from '../src/engine/judge.js';
import { JUDGE_RULES, loadRules, TRANSCRIBE_RULES } from '../src/engine/rules.js';
import { saveAndRebuild } from '../src/main/results.js';

// 가짜 정답표: 정답·허용·핵심·사례에 검사용 낱말을 넣어 1단계 지시문에 새지 않는지 본다
const key: AnswerKey = parseKey(JSON.stringify({
  세트: '두단계', 글: '가짜 글', 학기: '2026 2학기', 대상: { 학년: 3, 반: [1, 2], 인원: { '1': 20 } }, 확인: { 완료: true },
  채점규칙: { 넓은말: '인정' },
  정량: [
    { id: '1-1', 문항: 1, 설명: '빈칸 하나', 정답: '정답낱말가', 허용: ['허용낱말나'], 유형: '빈칸형' },
    { id: '2-1', 문항: 2, 설명: '문장', 정답: '정답 문장 다', 핵심: ['핵심낱말라'], 유형: '문장형' },
    { id: '3-1', 문항: 3, 설명: '요소 1', 정답: '요소마', 유형: '요소형', 배점: 2 },
    { id: '3-2', 문항: 3, 설명: '요소 2', 정답: '요소바', 유형: '요소형' },
    { id: '4-1', 문항: 4, 설명: '인용 1', 정답: '인용문장사', 유형: '논술형', 종류: '인용' },
  ],
  정성: [{ id: 'E1', 문항: 5, 설명: '확장' }],
  사례: [{ 단위: '2-1', 답: '사례답아', 판정: 'O', 일시: 'x', 출처: 'y' }],
}));
const v2 = await loadRules(TRANSCRIBE_RULES);
const v1 = await loadRules();
const info = { 엔진: 'cli' as const, 모델: 'm', effort: 'high', 규칙: TRANSCRIBE_RULES, 일시: 'x' };
const out = (over: Record<string, unknown> = {}) => ({
  page: 1, grade: 3, class: 1, number: 7, name: null, id_confidence: '확실',
  essays: [{ question: '4', text: '나는 인용문장사 라고 썼다' }],
  quant: [{ id: '1-1', answer: '정답낱말가' }, { id: '2-1', answer: '모르는 말' }, { id: '3-1', answer: '요소바' }, { id: '3-2', answer: '' }, { id: '4-1', answer: '모델이 넣은 글' }],
  qual: [{ id: 'E1', responded: true, answer: '생각' }], notes: [], ...over,
});

test('1단계 지시문·양식: 정답·허용·핵심·사례·채점 규칙이 없고 판정 칸도 없다', () => {
  const r = transcribeRequest({ imageJpegBase64: 'AAAA', key, rules: v2, page: 1, effort: 'high' });
  for (const secret of ['정답낱말가', '허용낱말나', '정답 문장 다', '핵심낱말라', '요소마', '인용문장사', '사례답아', '"정답"', '"허용"', '"핵심"', '"종류"',
    '# 정답표', '# 채점 규칙(이 세트)', '# 판정 사례', '# 순서 무관', '# 논술형 문항', '맞춤법이 다른 같은 뜻', '가짜 글']) assert.ok(!r.system.includes(secret), secret);
  assert.ok(r.system.startsWith('# 손글씨 답안지 전사 규칙 (transcribe-v2)'));
  for (const need of ['# 대상', '# 단위', '"설명": "요소 1"', '"유형": "논술형"']) assert.ok(r.system.includes(need), need);
  assert.equal(r.imageJpegBase64, 'AAAA');
  const s = r.schema as any;
  assert.deepEqual(s.properties.quant.items.required, ['id', 'answer']);
  assert.ok('essays' in s.properties);
  // v1(비교 측정용)은 그대로 정답표와 판정 칸을 둔다
  const old = transcribeRequest({ imageJpegBase64: 'AAAA', key, rules: v1, page: 1, effort: 'high' });
  assert.ok(old.system.includes('# 정답표') && old.system.includes('정답낱말가'));
  assert.deepEqual((old.schema as any).properties.quant.items.required, ['id', 'answer', 'verdict']);
});

test('1단계 설명 가리기: 같은 문항의 두 글자 이상 정답·허용·핵심어를 가리고, 한 글자 답과 다른 문항의 답은 두며, v1과 2단계는 설명 그대로다', () => {
  const k = parseKey(JSON.stringify({ 세트: '가리기', 글: '가짜 글', 학기: '2026 2학기', 대상: { 학년: 3, 반: [1] }, 정량: [
    { id: '1-1', 문항: 1, 설명: '요소 ① 큰 덩치', 정답: '큰 덩치', 허용: ['덩치'] },
    { id: '1-2', 문항: 1, 설명: '요소 ② 덩치 큰 친구', 정답: '키' },
    { id: '2-1', 문항: 2, 설명: '__주일에 큰 덩치', 정답: '일' }], 정성: [] }), 'test');
  const r = transcribeRequest({ imageJpegBase64: 'AAAA', key: k, rules: v2, page: 1, effort: 'high' });
  for (const need of ['"설명": "요소 ① __"', '"설명": "요소 ② __ 큰 친구"', '"설명": "__주일에 큰 덩치"']) assert.ok(r.system.includes(need), need);
  assert.ok(transcribeRequest({ imageJpegBase64: 'AAAA', key: k, rules: v1, page: 1, effort: 'high' }).system.includes('요소 ① 큰 덩치'));
});

test('1단계 지문: 있으면 지문 절과 지문을 넣고, 비었거나 없으면 넣지 않는다. 정답은 여전히 없고 v1에는 넣지 않는다', () => {
  const 지문 = '가짜 지문 첫 줄\n가짜 지문 둘째 줄';
  const r = transcribeRequest({ imageJpegBase64: 'AAAA', key, rules: v2, page: 1, effort: 'high', 지문 });
  assert.ok(r.system.includes('# 지문') && r.system.includes(지문));
  assert.ok(r.system.indexOf('# 지문') < r.system.lastIndexOf('# 출력')); // 규칙 본문의 '## 출력 필드'가 아니라 끝의 출력 절
  for (const secret of ['정답낱말가', '허용낱말나', '# 정답표']) assert.ok(!r.system.includes(secret), secret);
  for (const none of [undefined, '', '  \n ']) {
    assert.ok(!transcribeRequest({ imageJpegBase64: 'AAAA', key, rules: v2, page: 1, effort: 'high', 지문: none }).system.includes('# 지문'));
  }
  assert.ok(!transcribeRequest({ imageJpegBase64: 'AAAA', key, rules: v1, page: 1, effort: 'high', 지문 }).system.includes('가짜 지문'));
});

test('2단계 지시문: 학년·반·번호·이름과 대상 절이 없고, 정답표·채점 규칙·사례는 있다', async () => {
  const t: Transcript = { page: 1, 학년: 3, 반: 2, 번호: 17, 이름: '김가상', 식별확신: '확실', 정량: { '1-1': { 답: '딴말', 판정: '미채점' } }, 정성: { E1: { 응답: true, 답: '김가상의 생각' } }, 비고: ['김가상 메모'] };
  const r = judgeRequest(key, await loadRules(JUDGE_RULES), t);
  const all = `${r.system}\n${r.user}`;
  for (const bad of ['김가상', '# 대상', '학년은', '17', '"page"']) assert.ok(!all.includes(bad), bad);
  for (const need of ['# 정답표', '정답낱말가', '# 채점 규칙(이 세트)', '# 판정 사례', '사례답아', '# 논술형 문항']) assert.ok(r.system.includes(need), need);
});

test('toTranscript(1단계): 판정 없이 받아 프로그램이 정한 것만 정하고 나머지는 미채점, 논술형 답은 비운다', () => {
  const t = toTranscript(out(), key, 1, info);
  assert.deepEqual(Object.fromEntries(Object.entries(t.정량).map(([id, v]) => [id, [v.답, v.판정]])), {
    '1-1': ['정답낱말가', 'O'], // 정답 글자 일치
    '2-1': ['모르는 말', '미채점'],
    '3-1': ['요소바', '미채점'], // 다른 요소의 정답: 2단계가 자리를 옮길 일
    '3-2': ['', '빈칸'],
    '4-1': ['', '미채점'], // 글은 있다: 2단계가 글에서 뽑는다
  });
  assert.deepEqual(unjudgedUnits(key, t), ['2-1', '3-1', '4-1']);
  assert.equal(t.전사정보?.규칙, 'transcribe-v2');
  assert.deepEqual(t.비고, []); // 미채점에서 정한 것은 비고에 적지 않는다
  // 모델이 판정을 덧붙여도 쓰지 않는다
  const withVerdict = toTranscript(out({ quant: out().quant.map(q => ({ ...q, verdict: 'O' })) }), key, 1, info);
  assert.equal(withVerdict.정량['2-1']!.판정, '미채점');
  // 쓴 글이 없는 논술형은 빈칸, 글이 빠졌으면 다시 묻는다
  assert.equal(toTranscript(out({ essays: [{ question: '4', text: '  ' }] }), key, 1, info).정량['4-1']!.판정, '빈칸');
  assert.throws(() => toTranscript(out({ essays: [] }), key, 1, info), (e: unknown) => e instanceof EngineError && e.kind === 'invalid-output');
  // 사례와 같은 답은 사례대로
  assert.equal(toTranscript(out({ quant: out().quant.map(q => (q.id === '2-1' ? { ...q, answer: '사례답아' } : q)) }), key, 1, info).정량['2-1']!.판정, 'O');
});

test('미채점: 점수는 0점, 전사 읽기·검사는 받는다, 확인 완료로 만들 수 없다', async () => {
  const t = toTranscript(out(), key, 1, info);
  assert.doesNotThrow(() => validateTranscripts(key, [parseTranscript(JSON.stringify(t), 'p01.json')]));
  assert.equal(scoreOne(key, t).정량, 1); // 1-1만 O(1점), 미채점 단위는 0점
  assert.throws(() => planUnitResults(key, [t], { 단위: '2-1', 항목: [{ page: 1 }] }, new Date()), (e: unknown) => e instanceof DataError && /미채점/.test(e.message));
  assert.equal(planUnitResults(key, [t], { 단위: '2-1', 항목: [{ page: 1, 판정: 'X' }] }, new Date()).쓸전사[0]!.정량['2-1']!.판정, 'X');
  const dir = mkdtempSync(path.join(tmpdir(), 'geulnun-two-'));
  try {
    await mkdir(path.join(dir, 'transcripts'), { recursive: true });
    await writeFile(path.join(dir, '정답표.json'), JSON.stringify(key), 'utf-8');
    await assert.rejects(saveAndRebuild(dir, { ...t, 확인완료: true }, null, { version: 't' }), (e: unknown) => e instanceof DataError && /미채점/.test(e.message));
    const r = await saveAndRebuild(dir, t, null, { version: 't' });
    assert.ok(r.엑셀);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('엑셀: 미채점은 X와 다른 색·글로 보이고, 결과 시트 맨 위에 경고 한 줄, 문항 분석에 미채점 열', async () => {
  const t = toTranscript(out(), key, 1, info);
  const { rows, unmatched } = buildRows(key, null, [t]);
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'geulnun-two-')), 'r.xlsx');
  await writeResultXlsx(key, rows, unmatched, file, { 채점일시: 'x', 프로그램버전: 't', 전사정보: 'x' });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.getWorksheet('결과')!;
  assert.match(String(ws.getRow(1).getCell(1).value), /미채점 단위가 남은 답안지 1장\(단위 3개\)/);
  assert.equal(ws.getRow(2).getCell(1).value, '학년');
  assert.deepEqual((ws.views[0] as { ySplit?: number }).ySplit, 2);
  const head = (ws.getRow(2).values as unknown[]).slice(1);
  const col = (id: string) => head.indexOf(id) + 1;
  const student = ws.getRow([...Array(ws.rowCount).keys()].map(i => i + 1).find(n => ws.getRow(n).getCell(3).value === 7)!); // 인원 기준 행 사이의 3-1-7
  assert.equal(student.getCell(col('2-1')).value, '미채점');
  assert.equal(student.getCell(col('1-1')).value, 'O');
  const fill = (c: ExcelJS.Cell) => (c.fill?.type === 'pattern' ? c.fill.fgColor?.argb : null);
  assert.notEqual(fill(student.getCell(col('2-1'))), 'FFFDEAE7'); // X의 색이 아니다
  const an = wb.getWorksheet('문항 분석')!;
  assert.equal(an.getRow(1).getCell(12).value, '미채점');
  assert.equal(an.getRow(3).getCell(12).value, 1); // 2-1
  // 누가기록 세트 시트에도 0점으로 센 장 수
  assert.equal(buildCumulative([{ 폴더: 'a', key, rows, 채점일시: 'x', 규칙: 'transcribe-v2' }], null, 3).세트[0]!.미채점장, rows.filter(r => r.page !== null).length);
});

test('답안지 PDF: 미채점 단위에는 표시를 그리지 않고, 미채점이 남은 장에는 점수를 넣지 않는다', () => {
  const t = { ...toTranscript(out(), key, 1, info), 확인완료: true };
  const regions = Object.fromEntries(key.정량.map((u, i) => [u.id, { x: 0.1, y: 0.1 * (i + 1), w: 0.2, h: 0.05 }]));
  const k = { ...key, 답영역: regions };
  assert.deepEqual(unitMarks(k, t).map(m => `${m.단위}:${m.표시}`), ['1-1:circle', '3-2:slash']);
  const shapes = pageShapes(k, t, { width: 1654, height: 2339 }, { 표시: true, 점수: true, 미확인표시: false });
  assert.ok(!shapes.some(s => s.kind === 'text'));
});

test('v1 세트(판정 O·X·빈칸)는 그대로 읽히고 점수가 같다', () => {
  const FX = new URL('../../tests/fixtures/세트샘플/', import.meta.url);
  const k = parseKey(readFileSync(new URL('정답표.json', FX), 'utf-8'));
  const ts = ['p01.json', 'p02.json', 'p03.json'].map(n => parseTranscript(readFileSync(new URL(`transcripts/${n}`, FX), 'utf-8'), n));
  assert.doesNotThrow(() => validateTranscripts(k, ts));
  assert.deepEqual(ts.map(t => unjudgedUnits(k, t)), [[], [], []]);
  assert.deepEqual(ts.map(t => scoreOne(k, t).합계), ts.map(t => Object.values(t.정량).filter(v => v.판정 === 'O').length + Object.values(t.정성).filter(v => v.응답).length));
  // 한 번에 하는 v1 출력은 받은 판정을 그대로 쓴다
  const t = toTranscript({ ...out(), essays: undefined, quant: [{ id: '1-1', answer: 'x', verdict: 'X' }, { id: '3-1', answer: '', verdict: '빈칸' }] }, k, 1, { ...info, 규칙: 'transcribe-v1' });
  assert.deepEqual([t.정량['1-1']!.판정, t.정량['3-1']!.판정], ['X', '빈칸']);
});
