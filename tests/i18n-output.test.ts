import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { buildCriteria, DEFAULT_CRITERIA_OPTIONS } from '../src/core/criteria.js';
import { criteriaHtml } from '../src/core/criteria-html.js';
import { buildExamDoc } from '../src/core/exam-doc.js';
import type { ExamDoc } from '../src/core/exam.js';
import { localExamHtml } from '../src/core/local-exam-html.js';
import { isResultFileName, resultFileName, setFolderName } from '../src/core/names.js';
import { buildPayloadFromKey, decodeExamHash, encodeExamHash, examI18nJs } from '../src/core/online-exam.js';
import { parseRosterRows } from '../src/core/roster.js';
import { buildRows } from '../src/core/score.js';
import { loadSet } from '../src/core/setio.js';
import { writeResultXlsx } from '../src/core/xlsx.js';
import { feedbackRequest, feedbackSchema, feedbackText } from '../src/engine/feedback.js';
import { keyDraftRequest } from '../src/engine/keydraft.js';
import { languageDirective } from '../src/engine/output-language.js';
import { EngineError, userFacingMessage } from '../src/engine/provider.js';
import { loadRules } from '../src/engine/rules.js';
import { leaveDialogOptions, pickFileOptions } from '../src/main/dialogs.js';
import { installChildEnv, INSTALL_DONE_ENV } from '../src/main/launch.js';
import { LocalExamServer } from '../src/main/local-exam-server.js';
import { copySampleSet, defaultSemesterDir, SAMPLE_DIR } from '../src/main/sample.js';
import { statusText } from '../src/main/update.js';
import { LANGUAGE_CODES, setLanguage, type Language } from '../src/shared/i18n.js';
import { DICT, tx } from '../src/shared/text.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const HANGUL = /[가-힣]/;
const OTHERS = LANGUAGE_CODES.filter(l => l !== 'ko');
afterEach(() => setLanguage('ko'));

async function inTmp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'geulnun-i18n-'));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

test('엑셀: 언어마다 시트 이름과 머리글이 그 언어로 나오고, 파일 이름은 어느 언어로 만들어도 결과 파일로 알아본다', async () => {
  const { key, transcripts } = await loadSet(SAMPLE_DIR(ROOT));
  const heads = new Set<string>();
  for (const lang of LANGUAGE_CODES) await inTmp(async dir => {
    setLanguage(lang);
    const name = resultFileName(key, new Date(2026, 10, 6));
    const { rows, unmatched } = buildRows(key, null, transcripts);
    const file = path.join(dir, name);
    await writeResultXlsx(key, rows, unmatched, file, { 채점일시: 'x', 프로그램버전: 'test', 전사정보: 'x' });
    const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(file);
    const first = (wb.worksheets[0]!.getRow(1).values as unknown[]).slice(1).map(String);
    assert.equal(first[0], tx(lang, 'review.grade'));
    if (lang !== 'ko') assert.deepEqual([...wb.worksheets.map(w => w.name), ...first].filter(s => HANGUL.test(s)), [], lang);
    heads.add(wb.worksheets[0]!.name);
    setLanguage('ko');
    assert.ok(isResultFileName(name), name);
  });
  assert.ok(heads.size >= 9, [...heads].join()); // 첫 시트 이름이 한 언어로 굳지 않았다
});

const EXAM: ExamDoc = {
  글: 'x', 제목: 'T', 학기: 'S', 대상: { 학년: 1, 반: [1] }, 제시자료: [{ 번호: 1, 유형: '글', 내용: 'body', 출처: 'src' }], 성취기준: ['std'], 평가요소: ['el'],
  문항: [{ 번호: 1, 발문: 'Q', 유형: '단답형', kdot: 1, 난이도: '중', 출제의도: 'i', 예상오답: ['m'], 성취기준: 'std', 답란줄수: 1,
    정량단위: [{ id: '1-1', 문항: 1, 설명: 'd', 배점: 1, 정답: 'a', 유형: '단답형' }], 정성단위: [], 예시답안: [{ 수준: '상', 점수: 1, 답안: 'a', 해설: 'e' }] }],
} as unknown as ExamDoc;

test('채점 기준·시험지: 자료가 아닌 글은 모두 고른 언어이고 <html lang>과 글꼴이 이어진다', async () => {
  const css = await readFile(path.join(ROOT, 'src/renderer/criteria.css'), 'utf-8');
  const plain = { 세트: 'S', 글: 'T', 학기: 'S', 대상: { 학년: 1, 반: [1] }, 정성: [{ id: 'E1', 문항: 2, 설명: 'd' }],
    정량: [{ id: '1-1', 문항: 1, 설명: 'd', 정답: 'a', 유형: '단답형' as const }] };
  for (const lang of OTHERS) {
    for (const doc of [buildCriteria(plain, DEFAULT_CRITERIA_OPTIONS, lang, new Date(2026, 0, 2)),
      buildExamDoc(EXAM, { 종류: 'combined', 이름칸: true }, lang, new Date(2026, 0, 2)),
      buildExamDoc(EXAM, { 종류: 'teacher', 이름칸: true }, lang, new Date(2026, 0, 2))]) {
      const html = criteriaHtml(doc, 'criteria.css');
      assert.ok(html.includes(`<html lang="${lang}">`));
      assert.ok(!HANGUL.test(html), `${lang}: ${/.{0,30}[가-힣]+.{0,30}/.exec(html)?.[0]}`);
    }
  }
  for (const lang of ['ja', 'zh-CN', 'zh-TW', 'vi']) assert.ok(css.includes(`:lang(${lang}) body`), lang);
});

/** 학생 화면의 한국어 값(유형·판정 비교)과 주석을 뺀 나머지 */
const visible = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '')
  .replace(/const TEXT = .*;/, '').replace(/'(논술형|단답형|빈칸형|요소형|문장형|응답형|응답|미응답)'/g, '');

test('로컬 시험실 화면: 11개 언어로 나오고 스크립트가 깨지지 않으며 쓰는 글이 모두 심겨 있다', () => {
  for (const lang of LANGUAGE_CODES) {
    const html = localExamHtml(lang);
    assert.ok(html.includes(`<html lang="${lang}">`));
    assert.ok(html.includes(tx(lang, 'stu.serverDown').slice(0, 8)));
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    assert.doesNotThrow(() => new Function(script), lang);
    const text = JSON.parse(/const TEXT = (.*);/.exec(script)![1]!) as Record<string, string>;
    for (const [, k] of script.matchAll(/\bt\('([\w.]+)'/g)) assert.equal(text[k!], tx(lang, k as never), `${lang} ${k}`);
    assert.ok(!Object.keys(text).some(k => k.includes('.tip.')), '교사용 도움말은 학생에게 보내지 않는다');
    if (lang !== 'ko') assert.ok(!HANGUL.test(visible(html)), `${lang}: ${/.{0,40}[가-힣]+.{0,40}/.exec(visible(html))?.[0]}`);
  }
});

test('로컬 시험실 서버: 학생에게 보내는 오류도 교사가 고른 언어로 나온다', () => inTmp(async dir => {
  setLanguage('en');
  const folder = await copySampleSet(SAMPLE_DIR(ROOT), dir);
  const server = new LocalExamServer();
  const room = await server.start({ setDir: path.join(dir, folder), setFolder: folder, mode: 'exam', nameRequired: false, waitBeforeStart: false, onlyVerifiedFeedback: true, roster: null, version: 'test' });
  try {
    const base = `http://127.0.0.1:${room.port}`;
    assert.ok((await (await fetch(base)).text()).includes('<html lang="en">'));
    const res = await fetch(`${base}/api/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'NOPE', grade: 1, class: 1, number: 1 }) });
    assert.equal(res.status, 403);
    assert.equal((await res.json() as { error: string }).error, tx('en', 'srv.badCode'));
  } finally { await server.stop(); }
}));

test('온라인 응시: 링크에 언어가 들어가고(한국어는 예전 링크와 같게 비움), docs/exam의 언어 파일이 사전과 같다', async () => {
  const { key } = await loadSet(SAMPLE_DIR(ROOT));
  assert.ok(!('lang' in buildPayloadFromKey(key, 'x')));
  setLanguage('vi');
  assert.equal(decodeExamHash(encodeExamHash(buildPayloadFromKey(key, 'x'))).lang, 'vi');
  const js = (await readFile(path.join(ROOT, 'docs/exam/i18n.js'), 'utf-8')).replace(/\r\n/g, '\n');
  assert.equal(js, examI18nJs(), 'npm run build 뒤 node dist/scripts/exam-i18n.js로 다시 만드세요');
  const html = await readFile(path.join(ROOT, 'docs/exam/index.html'), 'utf-8');
  const used = [...html.matchAll(/\bt\('([\w.]+)'|data-t(?:-[a-z-]+)?="([\w.]+)"/g)].map(m => m[1] ?? m[2]!);
  assert.ok(used.length > 40);
  const window = {} as { GEULNUN_TEXT: Record<Language, Record<string, string>> };
  new Function('window', js)(window);
  for (const lang of LANGUAGE_CODES) assert.deepEqual(used.filter(k => !window.GEULNUN_TEXT[lang][k]), [], lang);
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  assert.doesNotThrow(() => new Function(script));
  assert.ok(!HANGUL.test(visible(script)), /.{0,40}[가-힣]+.{0,40}/.exec(visible(script))?.[0]);
});

test('AI 출력 언어: 한국어 지시문은 그대로, 다른 언어는 지시를 붙이되 스키마의 고정 값은 바꾸지 않는다', async () => {
  assert.equal(languageDirective('ko'), '');
  const rules = await loadRules('keydraft-v1');
  const input = { 글: 'g', 문제: 'q' };
  const ko = keyDraftRequest(input, rules);
  assert.equal(ko.system, rules.본문.trimEnd());
  for (const lang of OTHERS) {
    setLanguage(lang);
    const req = keyDraftRequest(input, rules);
    assert.ok(req.system.startsWith(ko.system) && req.system.endsWith(languageDirective(lang)));
    assert.deepEqual(req.schema, ko.schema);
    for (const fixed of ['빈칸형', '미채점', '확실', '추정', '불명', 'verbatim']) assert.ok(req.system.slice(ko.system.length).includes(fixed), `${lang} ${fixed}`);
  }
  assert.match(languageDirective('pt-BR'), /Brazilian Portuguese/);
  assert.match(languageDirective('zh-TW'), /Traditional Chinese|Chinese \(Taiwan\)/);
});

test('AI 피드백: 지시와 제목이 고른 언어이고 인용 검사와 양식은 같다', async () => {
  const key = { 세트: 's', 글: 'g', 학기: 'x', 대상: { 학년: 1, 반: [1] }, 정성: [], 정량: [{ id: '1-1', 문항: 1, 설명: 'd', 정답: 'a', 유형: '논술형' as const }] };
  const tr = { page: 1, 학년: 1, 반: 1, 번호: 1, 이름: null, 식별확신: '확실' as const, 정량: { '1-1': { 답: 'a', 판정: 'X' as const } }, 정성: {}, 비고: [], 논술글: { '1': '봄비가 온다' } };
  setLanguage('fr');
  const req = feedbackRequest(key, await loadRules('feedback-v1'), tr, 1);
  assert.ok(req.system.endsWith(languageDirective('fr')));
  assert.deepEqual(req.schema, feedbackSchema());
  assert.equal(JSON.parse(req.user).elements[0].verdict, 'X');
  const text = feedbackText({ summary: 'Bien.', strengths: [{ quote: '봄비가 온다', comment: 'Bon début.' }], improvements: [] }, '봄비가 온다');
  assert.equal(text, `Bien.\n\n${DICT.fr['fb.strengths']}\n- "봄비가 온다": Bon début.`);
});

test('명단 머리글: 지원 언어 모두로 읽고 대소문자를 가리지 않는다', () => {
  for (const lang of LANGUAGE_CODES) {
    const head = (['review.name', 'review.number', 'review.class', 'review.grade'] as const).map(k => tx(lang, k));
    assert.deepEqual(parseRosterRows([head, ['Kim', '3', '2', '1']], 'x.csv'), [{ 학년: 1, 반: 2, 번호: 3, 이름: 'Kim' }], lang);
  }
  assert.equal(parseRosterRows([['grade', 'CLASS', 'number', 'name'], [1, 2, 3, 'Kim']], 'x.csv')[0]!.번호, 3);
});

test('대화상자·업데이트·설치 창·AI 오류: 한국어가 아닌 언어에는 한글이 없다', () => {
  for (const lang of OTHERS) {
    setLanguage(lang);
    const d = leaveDialogOptions(lang);
    const kinds = ['rate-limit', 'signed-out', 'not-installed', 'needs-update', 'overloaded', 'network', 'timeout', 'refusal', 'invalid-output', 'unsafe-tools', 'cancelled', 'other'] as const;
    const shown = [d.message, d.detail, ...d.buttons, ...(['roster', 'online', 'exe'] as const).map(k => pickFileOptions(k, 'win32').filters[0]!.name),
      statusText({ kind: 'disabled', reason: 'dev' }, lang), statusText({ kind: 'disabled', reason: 'off' }, lang), statusText({ kind: 'none', version: '1' }, lang),
      installChildEnv('claude' as never, {})[INSTALL_DONE_ENV]!,
      ...kinds.map(k => userFacingMessage(new EngineError(k, 'x', k === 'rate-limit' ? Date.UTC(2026, 0, 2, 3, 4) : undefined, 'Codex')))];
    assert.deepEqual(shown.filter(s => !s || HANGUL.test(s)), [], lang);
    assert.equal(userFacingMessage(new EngineError('invalid-output', '모르는 세부 문장')), tx(lang, 'eng.invalidPlain'));
  }
});

test('샘플·학기 폴더: 다른 언어는 폴더 이름과 안내 글이 그 언어이고 세트는 그대로 열린다', () => inTmp(async dir => {
  for (const lang of OTHERS) {
    setLanguage(lang);
    assert.ok(!/[\\/:*?"<>|]/.test(tx(lang, 'fn.sample')), lang);
    const sem = defaultSemesterDir(dir, new Date(2027, 1, 10));
    assert.equal(path.dirname(sem), path.join(dir, 'Geulnun')); // 이름에 폴더 구분 글자가 없다
    assert.ok(path.basename(sem).includes('2026') && !HANGUL.test(path.basename(sem)));
    assert.ok(!HANGUL.test(setFolderName({ 세트: 's', 글: 'T', 학기: 'S', 대상: { 학년: 1, 반: [1] }, 정량: [], 정성: [] })), lang);
  }
  setLanguage('ja'); // 그림까지 베끼는 일이라 한 언어만 해 본다
  const folder = await copySampleSet(SAMPLE_DIR(ROOT), dir);
  assert.equal(folder, tx('ja', 'fn.sample'));
  const files = await readdir(path.join(dir, folder));
  assert.ok(files.includes('README.txt') && !files.some(f => f.startsWith('README_')));
  assert.equal((await loadSet(path.join(dir, folder))).transcripts.length, 3);
}));
