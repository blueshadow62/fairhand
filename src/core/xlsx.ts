import path from 'node:path';
import type ExcelJS from 'exceljs';
import { language } from '../shared/i18n.js';
import { noteText } from '../shared/messages.js';
import { label, tx, type TextKey } from '../shared/text.js';
import { loadExcel } from './excel.js';
import { fullScore, headcount, unitPoints } from './key.js';
import { DataError, type AnswerKey, type EssayFeedback, type Panjeong, type Row } from './types.js';

/** 명단있음: 명단으로 행을 만들었는지. 없으면 반별 인원이 있는 반만 미제출을 알 수 있다 */
/** 피드백: 장 번호 → 논술형 문항(번호를 글자로) → AI 피드백. 하나라도 있으면 'AI 피드백' 시트를 만든다 */
export interface ResultInfo { 채점일시: string; 프로그램버전: string; 전사정보: string; 명단있음?: boolean; 피드백?: Map<number, Record<string, EssayFeedback>> }

const WHO = ['학년', '반', '번호', '이름'] as const;
const WHO_KEYS: TextKey[] = ['review.grade', 'review.class', 'review.number', 'review.name'];
/** 이 파일을 만드는 언어의 글. 자료의 값(O·X·빈칸·유형…)은 바꾸지 않고 칸에 보이는 글만 옮긴다 */
const L = (key: TextKey, vars?: Record<string, string | number>): string => tx(language(), key, vars);
const who = (): string[] => WHO_KEYS.map(k => L(k));
const verdict = (v: Panjeong): string => label(language(), 'verdict', v);
const PERCENT = '0.0%';

/** head: 머리글 행 번호(기본 1). 결과 시트는 미채점 경고 줄이 있으면 그 아래가 머리글이다 */
interface Look { widths?: Record<number, number>; wrapCol?: number; students?: boolean; head?: number }

function finish(ws: ExcelJS.Worksheet, { widths = {}, wrapCol, students = false, head = 1 }: Look = {}): void {
  ws.getRow(head).font = { bold: true };
  // 학생 행 시트는 오른쪽 단위 열로 넘겨도 누구의 행인지 보이게 이름 열까지 고정한다.
  // 필터 범위는 엑셀이 직접 저장할 때처럼 마지막 행까지 잡는다
  ws.views = [{ state: 'frozen', ySplit: head, ...(students ? { xSplit: WHO.length } : {}) }];
  if (students) ws.autoFilter = { from: { row: head, column: 1 }, to: { row: ws.rowCount, column: ws.columnCount } };
  for (const [i, w] of Object.entries(widths)) ws.getColumn(Number(i)).width = w;
  if (wrapCol) ws.getColumn(wrapCol).alignment = { wrapText: true, vertical: 'top' };
}

const solid = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

/** 결과를 훑을 때 틀린 칸과 빈칸이 눈에 띄게. 미채점은 X(0점)와 헷갈리지 않게 다른 색 */
function mark(cell: ExcelJS.Cell, v: Panjeong | undefined): void {
  if (v === 'X') { cell.fill = solid('FFFDEAE7'); cell.font = { color: { argb: 'FFB42318' } }; }
  else if (v === '빈칸') cell.fill = solid('FFFFF4CC');
  else if (v === '미채점') { cell.fill = solid('FFE8E2F7'); cell.font = { color: { argb: 'FF5B3FA0' }, italic: true }; }
}

/** 미채점 단위가 남은 행 수와 단위 수(결과 시트의 경고 줄) */
function unjudgedCount(rows: Row[]): { 장: number; 단위: number } {
  const per = rows.map(r => Object.values(r.판정).filter(v => v === '미채점').length);
  return { 장: per.filter(n => n > 0).length, 단위: per.reduce((a, b) => a + b, 0) };
}

/**
 * 전사된 장(미확인 답안지 포함)을 센다. 미제출은 답안지가 없어 뺀다.
 * 응답형(정성)은 맞고 틀림이 없어 O·X 열에 넣는 대신 열 이름이 다른 표로 따로 둔다
 */
function addAnalysis(wb: ExcelJS.Workbook, key: AnswerKey, rows: Row[], unmatched: Row[]): void {
  const ws = wb.addWorksheet(L('xl.sheet.analysis'));
  const scored = [...rows, ...unmatched].filter(r => r.합계 !== null);
  const n = scored.length;
  const count = (f: (r: Row) => boolean) => scored.filter(f).length;
  const rate = (k: number) => (n ? k / n : null);
  const add = (values: (string | number | null)[], percentCols: number[] = []) => {
    const row = ws.addRow(values);
    for (const c of percentCols) row.getCell(c).numFmt = PERCENT;
    return row;
  };
  const table = (head: string[]) => { ws.addRow([]); add(head).font = { bold: true }; };

  // 미채점이 남은 세트에만 끝에 '미채점' 열을 둔다(정답률은 미채점을 O가 아닌 것으로 센 값이다)
  const anyUnjudged = scored.some(r => Object.values(r.판정).includes('미채점'));
  const unitHead = [L('xl.unitId'), L('key.col.question'), L('key.col.type'), L('key.col.desc'), L('key.col.points'), L('xl.sheets')];
  add([...unitHead, 'O', 'X', verdict('빈칸'), L('xl.correctRate'), L('xl.blankRate'), ...(anyUnjudged ? [verdict('미채점')] : [])]);
  for (const u of key.정량) {
    const by = (v: Panjeong) => count(r => (r.판정[u.id] ?? '빈칸') === v);
    const o = by('O'), b = by('빈칸');
    // 순서 무관 단위의 정답률은 '그 칸에 묶음의 정답 하나를 맞게 쓴 비율'이다(칸마다 판정). 계산은 같고 유형 칸에 표시만 한다
    add([u.id, u.문항, u.순서무관 === true ? L('xl.orderFree', { type: label(language(), 'unit', u.유형 ?? '빈칸형') }) : u.유형 ? label(language(), 'unit', u.유형) : null, u.설명, unitPoints(u), n, o, by('X'), b, rate(o), rate(b), ...(anyUnjudged ? [by('미채점')] : [])], [10, 11]);
  }
  if (key.정성.length) {
    table([...unitHead, L('xl.responded'), L('xl.notResponded'), L('xl.responseRate')]);
    for (const u of key.정성) {
      const yes = count(r => r.응답[u.id] === true);
      add([u.id, u.문항, label(language(), 'unit', '응답형'), u.설명, unitPoints(u), n, yes, n - yes, rate(yes)], [9]);
    }
  }

  table([L('review.class'), L('xl.pages'), L('xl.average'), L('xl.max'), L('xl.min'), L('xl.averageRate')]);
  const full = fullScore(key);
  const groups: [number | string, Row[]][] = [...new Set(key.대상.반)].sort((a, b) => a - b).map(반 => [반, rows.filter(r => r.반 === 반)]);
  // 학생에 붙지 않은 장은 어느 반인지 아직 정해지지 않았다
  if (unmatched.length) groups.push([L('xl.unmatched'), unmatched]);
  for (const [반, list] of groups) {
    const s = list.flatMap(r => (r.합계 === null ? [] : [r.합계]));
    const avg = s.length ? s.reduce((a, b) => a + b, 0) / s.length : null;
    const row = add([반, s.length, avg, s.length ? Math.max(...s) : null, s.length ? Math.min(...s) : null, avg !== null && full ? avg / full : null], [6]);
    row.getCell(3).numFmt = '0.00';
  }
  finish(ws, { widths: { 1: 14, 2: 7, 3: 10, 4: 30, 5: 7, 6: 18, 7: 8, 8: 10, 9: 10, 10: 10, 11: 13 }, wrapCol: 4 });
}

export async function writeResultXlsx(key: AnswerKey, rows: Row[], unmatched: Row[], out: string, info: ResultInfo): Promise<void> {
  const qty = key.정량.map(u => u.id);
  const qual = key.정성.map(u => u.id);
  const all = [...rows, ...unmatched], noStudent = new Set(unmatched);
  const cells = (r: Row) => [r.학년, r.반, r.번호, noStudent.has(r) && r.이름 ? noteText(r.이름) : r.이름]; // 미확인 장의 이름 칸은 우리가 쓴 '미확인 답안지(p01)'이다
  const wb = new (await loadExcel()).Workbook();

  let ws = wb.addWorksheet(L('xl.sheet.result'));
  const lead = [...who(), L('xl.total'), L('review.qty'), L('review.qual'), L('xl.notes')];
  const un = unjudgedCount(all);
  if (un.장) {
    const warn = ws.addRow([L('xl.warnUnjudged', { pages: un.장, units: un.단위 })]);
    warn.font = { bold: true, color: { argb: 'FF5B3FA0' } };
    warn.getCell(1).fill = solid('FFE8E2F7');
  }
  ws.addRow([...lead, ...qty, ...qual]);
  for (const r of all) {
    const row = ws.addRow([...cells(r), r.합계, r.정량, r.정성, noteText(r.비고) || null,
      ...qty.map(i => (r.판정[i] ? verdict(r.판정[i]!) : null)), ...qual.map(i => (r.응답[i] ? 'O' : null))]);
    qty.forEach((id, i) => mark(row.getCell(lead.length + 1 + i), r.판정[id]));
  }
  finish(ws, { widths: { 4: 20, 8: 50 }, wrapCol: 8, students: true, head: un.장 ? 2 : 1 });

  // 미제출자를 따로 출력·전달하려면 '결과'를 필터해야 했다. 붙은 장이 없는 대상 학생(미제출·번호 중복으로 미확정)을 반·번호 순으로 모은다
  ws = wb.addWorksheet(L('xl.sheet.absent'));
  ws.addRow([...who(), L('xl.reason')]);
  const absent = rows.filter(r => r.page === null);
  for (const r of absent) ws.addRow([...cells(r), noteText(r.비고)]);
  // 명단도 반별 인원도 없는 반은 낸 학생으로만 행을 만들어 미제출이 늘 0이다. '없습니다'로 오해하지 않게 따로 적는다
  const unknown = info.명단있음 ? [] : [...new Set(key.대상.반)].sort((a, b) => a - b).filter(반 => headcount(key, 반) === undefined);
  if (unknown.length) ws.addRow([L('xl.absentUnknown', { classes: unknown.join('·') })]);
  else if (!absent.length) ws.addRow([L('xl.noAbsent')]);
  finish(ws, { widths: { 4: 20, 5: 40 }, wrapCol: 5, students: absent.length > 0 });

  addAnalysis(wb, key, rows, unmatched);

  ws = wb.addWorksheet(L('xl.sheet.answers'));
  ws.addRow([...who(), ...qty, ...qual]);
  for (const r of all) ws.addRow([...cells(r), ...[...qty, ...qual].map(i => r.답[i] ?? null)]);
  finish(ws, { widths: { 4: 20 }, students: true });

  // 긴 글이라 결과 시트의 열 대신 학생·문항마다 한 행으로 따로 둔다
  const fb = all.flatMap(r => Object.entries((r.page !== null && info.피드백?.get(r.page)) || {})
    .filter(([, f]) => f.글.trim() !== '')
    .map(([q, f]) => ({ r, q, f })));
  if (fb.length) {
    ws = wb.addWorksheet(L('xl.sheet.feedback'));
    ws.addRow([...who(), L('key.col.question'), L('xl.teacherCheck'), L('xl.feedback')]);
    for (const { r, q, f } of fb) ws.addRow([...cells(r), Number(q), f.확인 ? L('xl.checked') : null, f.글]);
    finish(ws, { widths: { 4: 20, 6: 12, 7: 90 }, wrapCol: 7, students: true });
  }

  ws = wb.addWorksheet(L('xl.sheet.key'));
  ws.addRow(['id', L('key.col.question'), L('key.col.desc'), L('xl.answer'), L('xl.allow'), L('xl.keywords'), L('key.col.points')]);
  for (const u of key.정량) ws.addRow([u.id, u.문항, u.설명, u.정답, (u.허용 ?? []).join(', '), (u.핵심 ?? []).join(', '), unitPoints(u)]);
  for (const u of key.정성) ws.addRow([u.id, u.문항, u.설명, null, null, null, unitPoints(u)]);
  finish(ws, { widths: { 3: 30, 4: 34, 5: 20 } });

  ws = wb.addWorksheet(L('xl.sheet.info'));
  for (const [k, v] of [
    [L('xl.set'), key.세트], [L('xl.text'), key.글], [L('xl.semester'), key.학기], [L('review.grade'), key.대상.학년], [L('review.class'), key.대상.반.join(', ')],
    [L('xl.full'), fullScore(key)], [L('xl.gradedAt'), info.채점일시], [L('xl.transcription'), info.전사정보], [L('xl.version'), info.프로그램버전],
    [L('xl.keyCheck'), key.확인?.완료 ? L('xl.keyDone', { when: key.확인.일시 ?? '' }).trim() : L('xl.keyOpen')],
  ]) ws.addRow([k, v]);
  ws.getColumn(1).width = 16; ws.getColumn(2).width = 60;

  try { await wb.xlsx.writeFile(out); }
  catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' || code === 'EISDIR')
      throw new DataError(`${path.basename(out)}을(를) 닫고 다시 저장해 주세요`);
    throw e;
  }
}
