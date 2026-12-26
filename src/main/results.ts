import { readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildCumulative, writeCumulativeXlsx, type SetSummary } from '../core/cumulative.js';
import { cumulativeFileName, isResultFileName, resultFileName } from '../core/names.js';
import { errorText } from '../shared/messages.js';
import { tx } from '../shared/text.js';
import { language, locale } from '../shared/i18n.js';
import { buildRows } from '../core/score.js';
import { loadSet, saveTranscript } from '../core/setio.js';
import { DataError, type AnswerKey, type Student, type Transcript } from '../core/types.js';
import { writeResultXlsx } from '../core/xlsx.js';
import { listSets } from './paths.js';

export interface ResultDeps { version: string; now?: () => Date }

export function friendlyFsError(e: unknown, what: string): DataError {
  if (e instanceof DataError) return e;
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'EISDIR') return new DataError(`${what}이 다른 프로그램에서 열려 있어 쓸 수 없습니다. 닫은 뒤 다시 해 주세요`);
  return new DataError(`${what}을 쓰지 못했습니다: ${(e as Error)?.message ?? String(e)}`);
}

const stamp = (d: Date) => d.toLocaleString(locale());

export async function rebuildResult(setDir: string, roster: Student[] | null, deps: ResultDeps): Promise<{ 엑셀: string }> {
  const now = deps.now ?? (() => new Date());
  const { key, transcripts } = await loadSet(setDir);
  if (!transcripts.length) throw new DataError('전사 파일이 하나도 없어 엑셀을 만들 수 없습니다');
  const { rows, unmatched } = buildRows(key, roster, transcripts);
  const out = path.join(setDir, resultFileName(key, now()));
  const 전사정보 = [...new Set(transcripts.map(t => t.전사정보 ? `${t.전사정보.엔진}/${t.전사정보.모델}/${t.전사정보.규칙}${t.전사정보.채점 ? `+${t.전사정보.채점}` : ''}` : tx(language(), 'xl.person')))].join(', ');
  try { await writeResultXlsx(key, rows, unmatched, out, { 채점일시: stamp(now()), 프로그램버전: deps.version, 전사정보, 명단있음: !!roster,
    피드백: new Map(transcripts.flatMap(t => (t.피드백 ? [[t.page, t.피드백] as const] : []))) }); }
  catch (e) { throw friendlyFsError(e, '엑셀 파일'); }
  return { 엑셀: out };
}

/** 세트 폴더에서 가장 최근에 쓴 채점결과 엑셀(검토에서 저장할 때마다 다시 만든다). 날짜가 다른 파일이 여럿 남아 있어 수정 시각으로 고른다. 없으면 null */
export async function latestResult(setDir: string): Promise<string | null> {
  const files = (await readdir(setDir).catch(() => [] as string[])).filter(isResultFileName).map(n => path.join(setDir, n));
  const dated = await Promise.all(files.map(async file => ({ file, t: (await stat(file).catch(() => null))?.mtimeMs ?? -1 })));
  dated.sort((a, b) => b.t - a.t || b.file.localeCompare(a.file));
  return dated[0]?.file ?? null;
}

/** 전사는 반드시 저장한다. 엑셀이 열려 있어 못 쓰면 그 사실만 알린다(검토 화면의 저장). */
export async function saveAndRebuild(setDir: string, t: Transcript, roster: Student[] | null, deps: ResultDeps): Promise<{ 엑셀?: string; 엑셀오류?: string }> {
  // 화면만 믿지 않는다: 미채점이 남은 장이 '확인 완료'로 저장되면 0점이 확정된 것처럼 보인다
  const unjudged = Object.entries(t.정량).filter(([, v]) => v.판정 === '미채점').map(([id]) => id);
  if (t.확인완료 && unjudged.length) throw new DataError(`p${String(t.page).padStart(2, '0')}: 미채점 단위(${unjudged.join(', ')})가 남아 확인 완료로 저장하지 않았습니다. 판정을 고른 뒤 확인하세요`);
  try { await saveTranscript(setDir, t); } catch (e) { throw friendlyFsError(e, `전사 파일 p${String(t.page).padStart(2, '0')}.json`); }
  try { return await rebuildResult(setDir, roster, deps); }
  catch (e) { return { 엑셀오류: errorText(e) }; }
}

export async function buildAllCumulative(semesterDir: string, roster: Student[] | null, deps: ResultDeps): Promise<{ 파일: string[] }> {
  const now = deps.now ?? (() => new Date());
  const sets = await listSets(semesterDir); // 폴더명순(누가기록 열 순서)
  const byGrade = new Map<number, SetSummary[]>();
  let 학기 = '';
  for (const s of sets) {
    const { key, transcripts } = await loadSet(path.join(semesterDir, s.폴더));
    if (!transcripts.length) continue;
    const { rows } = buildRows(key, roster, transcripts); // unmatched는 넣지 않는다: '미확인 답안지' 학생이 생긴다
    학기 = 학기 || key.학기;
    const list = byGrade.get(key.대상.학년) ?? [];
    list.push({ 폴더: s.폴더, key, rows, 채점일시: stamp(now()), 규칙: transcripts[0]!.전사정보?.규칙 ?? tx(language(), 'xl.person') });
    byGrade.set(key.대상.학년, list);
  }
  if (!byGrade.size) throw new DataError('채점된 세트가 없어 누가기록을 만들 수 없습니다');
  const 파일: string[] = [];
  for (const [학년, list] of byGrade) {
    const out = path.join(semesterDir, cumulativeFileName(학기, 학년, now()));
    try { await writeCumulativeXlsx(buildCumulative(list, roster, 학년), out); } catch (e) { throw friendlyFsError(e, '누가기록 파일'); }
    파일.push(out);
  }
  return { 파일 };
}

/** 정답표를 임시 파일에 쓴 뒤 바꿔치기(쓰다 끊겨도 깨지지 않게) */
export async function saveKeyFile(setDir: string, key: AnswerKey): Promise<void> {
  const target = path.join(setDir, '정답표.json'), tmp = `${target}.tmp`;
  try { await writeFile(tmp, JSON.stringify(key, null, 1), 'utf-8'); await rename(tmp, target); }
  catch (e) { await rm(tmp, { force: true }).catch(() => undefined); throw friendlyFsError(e, '정답표.json'); }
}
