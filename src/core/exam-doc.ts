import { language } from '../shared/i18n.js';
import { label as shown, tx, type TextKey } from '../shared/text.js';
import type { CriteriaBlock, CriteriaColumn, CriteriaDoc, CriteriaFormat, CriteriaLang } from './criteria.js';
import { examToKey, type ExamDoc, type ExamItem } from './exam.js';
import { itemPoints } from './exam-check.js';
import { fullScore, unitPoints } from './key.js';
import { dateTag, gradeTag, safeName } from './names.js';

/** combined: 통합형(문항+답란), split: 분리형(앞쪽 문항지 + 새 쪽 답안지), teacher: 교사용 출제 원안·채점 기준표 */
export type ExamExportKind = 'combined' | 'split' | 'teacher';

export interface ExamExportOptions {
  형식: CriteriaFormat;
  종류: ExamExportKind;
  이름칸: boolean;
  /** 비우면 원본 문항, 변형 이름을 넣으면 해당 변형 버전의 문항으로 출력한다 */
  변형?: string;
}

export const DEFAULT_EXAM_EXPORT_OPTIONS: ExamExportOptions = { 형식: 'pdf', 종류: 'combined', 이름칸: false };

export function examExportOptionsArg(raw: unknown): ExamExportOptions {
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  return {
    형식: o.형식 === 'hwpx' ? 'hwpx' : 'pdf',
    종류: o.종류 === 'split' || o.종류 === 'teacher' ? o.종류 : 'combined',
    이름칸: o.이름칸 === true,
    ...(typeof o.변형 === 'string' && o.변형.trim() ? { 변형: o.변형.trim() } : {}),
  };
}

const clean = (s: string): string => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ');

function cols(defs: [string, number, 'left' | 'center'][]): CriteriaColumn[] {
  const sum = defs.reduce((s, d) => s + d[1], 0);
  return defs.map(([label, w, align]) => ({ label, width: w / sum, align }));
}

function activeItems(doc: ExamDoc, variant?: string): { items: ExamItem[]; suffix: string } {
  if (!variant) return { items: doc.문항, suffix: '' };
  const found = doc.변형버전?.find(v => v.이름 === variant);
  return found ? { items: found.문항, suffix: ` (${found.이름})` } : { items: doc.문항, suffix: '' };
}

function answerLines(q: ExamItem): number {
  if (q.답란줄수 && q.답란줄수 > 0) return q.답란줄수;
  if (q.유형 === '빈칸형' || q.유형 === '단답형') return 1;
  if (q.유형 === '문장형') return 3;
  if (q.유형 === '요소형') return Math.max(3, q.정량단위.length * 2);
  if (q.유형 === '논술형') return 8;
  return 4;
}

function studentIdTable(이름칸: boolean, lang: CriteriaLang): CriteriaBlock {
  const names: TextKey[] = ['review.grade', 'review.class', 'review.number', ...(이름칸 ? ['review.name' as const] : [])];
  const c = cols(names.map(k => [tx(lang, k), k === 'review.name' ? 2 : 1, 'center']));
  return { kind: 'table', columns: c, rows: [c.map(() => ' ')] };
}

function answerBox(q: ExamItem, lang: CriteriaLang): CriteriaBlock {
  const lines = answerLines(q);
  const label = tx(lang, 'doc.answerBox', { n: q.번호, points: itemPoints(q) });
  const blank = Array.from({ length: lines }, () => ' ').join('\n');
  if (q.유형 === '빈칸형' && q.정량단위.length > 1) {
    return {
      kind: 'table',
      columns: cols([[tx(lang, 'doc.blank'), 1.4, 'center'], [label, 8.6, 'left']]),
      rows: q.정량단위.map((u, i) => [`(${i + 1}) ${u.설명 ? clean(u.설명) : u.id}`, ' ']),
    };
  }
  return { kind: 'table', columns: cols([[label, 1, 'left']]), rows: [[blank]] };
}

function stimulusBlocks(doc: ExamDoc, lang: CriteriaLang): CriteriaBlock[] {
  const blocks: CriteriaBlock[] = [];
  for (const s of doc.제시자료) {
    const title = [tx(lang, 'doc.passage', { n: s.번호 }), s.제목 ? clean(s.제목) : ''].filter(Boolean).join(' ');
    const body = [clean(s.내용), s.출처 ? tx(lang, 'doc.source', { text: clean(s.출처) }) : ''].filter(Boolean).join('\n\n');
    blocks.push({ kind: 'table', columns: cols([[title, 1, 'left']]), rows: [[body]] });
  }
  return blocks;
}

function itemPromptBlocks(q: ExamItem, lang: CriteriaLang): CriteriaBlock[] {
  const pts = itemPoints(q);
  const head = tx(lang, 'doc.question', { n: q.번호, points: pts });
  const out: CriteriaBlock[] = [
    { kind: 'heading', text: head },
    { kind: 'note', text: clean(q.발문) },
  ];
  if (q.조건?.length) {
    out.push({ kind: 'list', items: q.조건.map(c => tx(lang, 'doc.condition', { text: clean(c) })) });
  }
  return out;
}

/** 출제 원안으로 인쇄·편집용 문서(CriteriaDoc)를 만든다. PDF와 HWPX가 같은 내용을 출력한다 */
export function buildExamDoc(doc: ExamDoc, o: Pick<ExamExportOptions, '종류' | '이름칸' | '변형'>, lang: CriteriaLang, now: Date): CriteriaDoc {
  const { items, suffix } = activeItems(doc, o.변형);
  const viewDoc: ExamDoc = { ...doc, 문항: items };
  const total = fullScore(examToKey(viewDoc));
  const L = (key: TextKey, vars?: Record<string, string | number>): string => tx(lang, key, vars);
  const title = `${clean(doc.제목)}${suffix}`;
  const kdot = (q: ExamItem): string => `K-DOT ${q.kdot} (${L(`kdot.${q.kdot}.skill`)})`;
  const 반 = [...doc.대상.반].sort((a, b) => a - b).join('·');
  const 머리: [string, string][] = [
    [L('xl.semester'), clean(doc.학기)],
    [L('doc.target'), L('doc.targetValue', { grade: doc.대상.학년, classes: 반 })],
    ...(doc.교과단원 ? [[L('doc.subject'), clean(doc.교과단원)] as [string, string]] : []),
    [L('doc.full'), L('doc.points', { n: total })],
  ];
  const blocks: CriteriaBlock[] = [];

  if (o.종류 === 'combined') {
    blocks.push(studentIdTable(o.이름칸, lang));
    blocks.push(...stimulusBlocks(doc, lang));
    for (const q of items) {
      blocks.push(...itemPromptBlocks(q, lang));
      blocks.push(answerBox(q, lang));
    }
  } else if (o.종류 === 'split') {
    blocks.push(...stimulusBlocks(doc, lang));
    for (const q of items) blocks.push(...itemPromptBlocks(q, lang));
    blocks.push({ kind: 'pageBreak' });
    blocks.push({ kind: 'heading', text: L('doc.answerSheet', { title }) });
    blocks.push(studentIdTable(o.이름칸, lang));
    for (const q of items) blocks.push(answerBox(q, lang));
  } else {
    // 교사용 출제 원안·채점 기준표
    if (doc.성취기준.length) {
      blocks.push({ kind: 'heading', text: L('doc.standards') });
      blocks.push({ kind: 'list', items: doc.성취기준.map(clean) });
    }
    if (doc.평가요소.length) {
      blocks.push({ kind: 'heading', text: L('doc.elements') });
      blocks.push({ kind: 'list', items: doc.평가요소.map(clean) });
    }
    blocks.push({ kind: 'heading', text: L('doc.blueprint') });
    blocks.push({
      kind: 'table',
      columns: cols([
        [L('key.col.question'), 0.8, 'center'],
        [L('key.col.type'), 1.3, 'center'],
        ['K-DOT', 2.2, 'left'],
        [L('doc.difficulty'), 1, 'center'],
        [L('key.col.points'), 0.9, 'center'],
        [L('doc.intent'), 3.8, 'left'],
      ]),
      rows: items.map(q => [
        String(q.번호), shown(lang, 'unit', q.유형), kdot(q),
        shown(lang, 'diff', q.난이도), String(itemPoints(q)), clean(q.출제의도 ?? ''),
      ]),
    });
    if (doc.제시자료.length) {
      blocks.push({ kind: 'heading', text: L('doc.passages') });
      blocks.push(...stimulusBlocks(doc, lang));
    }
    for (const q of items) {
      blocks.push(...itemPromptBlocks(q, lang));
      const metaLine = [
        kdot(q),
        L('doc.difficultyValue', { text: shown(lang, 'diff', q.난이도) }),
        q.성취기준 ? L('doc.standard', { text: clean(q.성취기준) }) : '',
        q.출제의도 ? L('doc.intentValue', { text: clean(q.출제의도) }) : '',
      ].filter(Boolean).join(' · ');
      blocks.push({ kind: 'note', text: metaLine });
      if (q.정량단위.length) {
        blocks.push({
          kind: 'table',
          columns: cols([
            ['id', 0.9, 'center'],
            [L('doc.scoringElement'), 2.4, 'left'],
            [L('doc.answer'), 2.5, 'left'],
            [L('doc.allowKeywords'), 2.4, 'left'],
            [L('key.col.points'), 0.8, 'center'],
          ]),
          rows: q.정량단위.map(u => [
            u.id,
            u.종류 ? `[${L(u.종류 === '인용' ? 'doc.quote' : 'doc.term')}] ${clean(u.설명)}` : clean(u.설명),
            clean(u.정답),
            [u.허용?.length ? L('doc.allowValue', { text: u.허용.map(clean).join(', ') }) : '',
              u.핵심?.length ? L('doc.keywordsValue', { text: u.핵심.map(clean).join(', ') }) : ''].filter(Boolean).join('\n'),
            String(unitPoints(u)),
          ]),
        });
      }
      if (q.정성단위.length) {
        blocks.push({
          kind: 'table',
          columns: cols([['id', 1.2, 'center'], [L('doc.responseElement'), 7.8, 'left'], [L('key.col.points'), 1, 'center']]),
          rows: q.정성단위.map(u => [u.id, clean(u.설명), String(unitPoints(u))]),
        });
      }
      if (q.예시답안?.length) {
        blocks.push({
          kind: 'table',
          columns: cols([
            [L('doc.level'), 0.9, 'center'],
            [L('doc.score'), 0.9, 'center'],
            [L('doc.sampleAnswer'), 4.6, 'left'],
            [L('doc.rationale'), 3.6, 'left'],
          ]),
          rows: q.예시답안.map(a => [shown(lang, 'diff', a.수준), String(a.점수), clean(a.답안), clean(a.해설)]),
        });
      }
      if (q.예상오답?.length) {
        blocks.push({ kind: 'list', items: q.예상오답.map(m => L('doc.mistake', { text: clean(m) })) });
      }
    }
  }

  return {
    lang,
    제목: L(o.종류 === 'teacher' ? 'doc.titleTeacher' : o.종류 === 'split' ? 'doc.titleSplit' : 'doc.titleCombined', { title }),
    머리,
    blocks,
    끝: L('doc.made', { date: dateTag(now) }),
  };
}

export function examExportFileName(doc: ExamDoc, o: Pick<ExamExportOptions, '형식' | '종류' | '변형'>): string {
  const lang = language();
  const kind = tx(lang, o.종류 === 'teacher' ? 'fn.examTeacher' : o.종류 === 'split' ? 'fn.examSplit' : 'fn.exam');
  const ver = o.변형 ? `_${o.변형}` : '';
  return safeName(`${doc.학기}_${gradeTag(doc.대상.학년)}_${doc.제목}${ver}_${kind}.${o.형식}`);
}
