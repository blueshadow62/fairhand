import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { language } from '../shared/i18n.js';
import { tx } from '../shared/text.js';
import { uniqueFolderName } from './paths.js';

export const SAMPLE_DIR = (root: string): string => path.join(root, 'resources', 'sample', '봄비');

/** fs.cp 대신 readFile·writeFile로: 설치한 앱에서는 원본이 asar 안이라 Electron이 읽기만 대신해 준다 */
async function copyDir(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const d of await readdir(from, { withFileTypes: true })) {
    const a = path.join(from, d.name), b = path.join(to, d.name);
    if (d.isDirectory()) await copyDir(a, b); else await writeFile(b, await readFile(a));
  }
}

/** 학기 폴더에 샘플 세트를 넣는다. 이미 있으면 ' (2)'처럼 새 이름으로(덮어쓰지 않음) */
export async function copySampleSet(sampleDir: string, semesterDir: string): Promise<string> {
  const 폴더 = uniqueFolderName(semesterDir, tx(language(), 'fn.sample'), existsSync);
  const dir = path.join(semesterDir, 폴더);
  await copyDir(sampleDir, dir);
  if (language() !== 'ko') { // 샘플의 지문·답안은 한국어 그대로 두고 안내 글만 읽을 수 있게 바꾼다
    await rm(path.join(dir, 'README_인쇄글자_샘플.txt'), { force: true });
    await writeFile(path.join(dir, 'README.txt'), tx(language(), 'sample.readme') + '\n', 'utf-8');
  }
  return 폴더;
}

/** 문서/글눈/YYYY-N학기(다른 언어는 문서/Geulnun/그 언어의 학기 이름). 3~8월 1학기, 9~12월 2학기, 1·2월은 앞 해의 2학기(학년도 기준) */
export function defaultSemesterDir(documentsDir: string, now: Date): string {
  const m = now.getMonth() + 1;
  const year = m <= 2 ? now.getFullYear() - 1 : now.getFullYear();
  const term = m >= 3 && m <= 8 ? 1 : 2;
  return language() === 'ko' ? path.join(documentsDir, '글눈', `${year}-${term}학기`)
    : path.join(documentsDir, 'Geulnun', tx(language(), `sem.${term}`, { year }));
}

export async function makeDefaultSemester(documentsDir: string, now: Date = new Date()): Promise<string> {
  const dir = defaultSemesterDir(documentsDir, now);
  await mkdir(dir, { recursive: true });
  return dir;
}
