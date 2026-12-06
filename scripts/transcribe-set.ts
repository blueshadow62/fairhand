import { parseArgs } from 'node:util';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadSet, listPages, readSourceText, transcriptFileName, writeJsonAtomic } from '../src/core/setio.js';
import { parseTranscript, unjudgedUnits } from '../src/core/transcript.js';
import { JUDGE_RULES, loadRules, TRANSCRIBE_RULES } from '../src/engine/rules.js';
import { CliProvider } from '../src/engine/cli.js';
import { ApiProvider } from '../src/engine/api.js';
import { judgePage } from '../src/engine/judge.js';
import { transcribeSet } from '../src/engine/transcribe.js';
import { userFacingMessage, type Effort } from '../src/engine/provider.js';
import { DataError, type Transcript } from '../src/core/types.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  engine: { type: 'string', default: 'cli' }, pages: { type: 'string' }, effort: { type: 'string', default: 'high' }, model: { type: 'string', default: 'claude-opus-5-5' },
  out: { type: 'string' }, force: { type: 'boolean', default: false }, positions: { type: 'boolean', default: false }, concurrency: { type: 'string', default: '1' },
  rules: { type: 'string', default: TRANSCRIBE_RULES }, judge: { type: 'boolean', default: false }, source: { type: 'string' }, 'no-source': { type: 'boolean', default: false } } });
const setDir = positionals[0];
// --positions: 앱 설정 '답 위치 받기'와 같은 지시문·양식(정량 단위마다 답의 세로 위치)으로 전사한다. 켜고 끈 두 결과를 eval로 비교한다
// --rules transcribe-v1: 비교 측정용으로 옛 한 번에 전사·판정. 기본(transcribe-v2)은 1단계 전사만 하고 정하지 못한 단위는 미채점으로 둔다
// --source <txt>: 1단계에 줄 지문 파일(없으면 세트의 원본/지문.txt). 세트 폴더에 쓰지 않고 지문을 바꿔 잴 때. --no-source: 지문 없이(비교용)
// --judge: 전사하지 않고, 이미 전사한 장(--out 폴더, 없으면 세트의 transcripts)의 미채점 단위를 2단계(judge-v1)로 채점해 같은 곳에 쓴다
if (!setDir) { console.error('사용법: npm run transcribe -- "<세트 폴더>" --engine cli|api [--pages 1-3,7] [--effort high] [--model claude-opus-5-5|claude-sonnet-5-5] [--out <폴더>] [--force] [--positions] [--concurrency 3] [--rules transcribe-v1|transcribe-v2] [--source <지문.txt>] [--no-source] [--judge]'); process.exit(2); }

function parsePages(spec: string | undefined, all: number[]): number[] {
  if (!spec) return all;
  const out = new Set<number>();
  for (const part of spec.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) throw new DataError(`--pages 형식이 잘못됨: ${part}`);
    const a = Number(m[1]), b = Number(m[2] ?? m[1]);
    for (let p = a; p <= b; p++) if (all.includes(p)) out.add(p);
  }
  return [...out].sort((x, y) => x - y);
}

async function readTranscripts(dir: string): Promise<Transcript[]> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter(n => /^p\d+\.json$/i.test(n));
  return Promise.all(names.map(async n => parseTranscript(await readFile(path.join(dir, n), 'utf-8'), n)));
}

try {
  const { key } = await loadSet(setDir);
  const provider = values.engine === 'api' ? new ApiProvider({ apiKey: process.env.ANTHROPIC_API_KEY, model: values.model }) : new CliProvider({ model: values.model });
  const ac = new AbortController();
  process.on('SIGINT', () => ac.abort());
  let inTok = 0, outTok = 0;
  const outDir = values.out ? path.resolve(values.out) : path.join(setDir, 'transcripts');
  if (values.judge) {
    const rules = await loadRules(JUDGE_RULES);
    const all = await readTranscripts(outDir);
    const wanted = new Set(parsePages(values.pages, all.map(t => t.page)));
    const todo = all.filter(t => wanted.has(t.page) && unjudgedUnits(key, t).length).sort((a, b) => a.page - b.page);
    let failed = 0;
    for (const [i, t] of todo.entries()) {
      const started = Date.now();
      try {
        const r = await judgePage(provider, key, rules, t, ac.signal, values.effort as Effort, { 미채점만: true });
        await writeJsonAtomic(outDir, transcriptFileName(t.page), r.transcript);
        inTok += r.inputTokens ?? 0; outTok += r.outputTokens ?? 0;
        console.log(`${i + 1}/${todo.length} p${String(t.page).padStart(2, '0')} 채점 입력 ${r.inputTokens ?? '-'} 출력 ${r.outputTokens ?? '-'} 초 ${Math.round((Date.now() - started) / 1000)}`);
      } catch (e) { failed++; console.log(`  p${String(t.page).padStart(2, '0')}: ${userFacingMessage(e)}`); }
    }
    console.log(`끝(채점): ${todo.length - failed}장, 실패 ${failed}, 토큰 입력 ${inTok} 출력 ${outTok}`);
    process.exit(failed ? 1 : 0);
  }
  const rules = await loadRules(values.rules);
  const pages = parsePages(values.pages, await listPages(setDir));
  const 지문 = values['no-source'] ? '' : values.source ? await readFile(values.source, 'utf-8') : await readSourceText(setDir);
  console.log(`지문: ${지문.trim() ? `${지문.trim().length}자` : '없음'}`);
  const r = await transcribeSet(provider, setDir, key, rules, pages, ac.signal, {
    effort: values.effort as Effort, outDir: values.out ? outDir : undefined, force: values.force, 위치: values.positions, 동시: Number(values.concurrency) || 1, 지문,
    onProgress: e => { inTok += e.inputTokens ?? 0; outTok += e.outputTokens ?? 0; console.log(`${e.done}/${e.total} p${String(e.page).padStart(2, '0')} 입력 ${e.inputTokens ?? '-'} 출력 ${e.outputTokens ?? '-'} 초 ${e.ms === undefined ? '-' : Math.round(e.ms / 1000)}`); },
  });
  console.log(`끝: 성공 ${r.ok.length}, 실패 ${r.failed.length}, 건너뜀 ${r.skipped.length}, 토큰 입력 ${inTok} 출력 ${outTok}`);
  for (const f of r.failed) console.log(`  p${String(f.page).padStart(2, '0')}: ${f.error}`);
  process.exit(r.failed.length ? 1 : 0);
} catch (e) {
  if (e instanceof DataError) { console.error(`멈춤: ${e.message}`); process.exit(1); }
  throw e;
}
