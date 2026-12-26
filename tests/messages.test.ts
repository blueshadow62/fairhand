import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { LANGUAGE_CODES } from '../src/shared/i18n.js';
import { errorText, localizeMessage, MESSAGE_KEYS, noteText } from '../src/shared/messages.js';
import { DICT } from '../src/shared/text.js';

const HANGUL = /[가-힣]/;
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []);
const source = ['src/core', 'src/main', 'src/engine'].flatMap(files).map(f => readFileSync(f, 'utf-8')).join('\n');

/** 코드가 던지는 문장. ${…} 자리는 이름 같은 값으로 채운다. 값만으로 된 문장은 뺀다 */
const thrown = (): string[] => {
  const out: string[] = [];
  for (const m of source.matchAll(/new (?:DataError|EngineError\('[\w-]+',) ?\(?(?:'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g)) out.push((m[1] ?? m[2]!).replace(/\\([`'])/g, '$1'));
  for (const m of source.matchAll(/new DataError\((?:'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g)) out.push((m[1] ?? m[2]!).replace(/\\([`'])/g, '$1'));
  return [...new Set(out.map(s => s.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, '7')))].filter(s => HANGUL.test(s));
};

test('코드가 던지는 DataError 문장은 모두 다른 언어로 옮겨진다', () => {
  const data = [...source.matchAll(/new DataError\((?:'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g)]
    .map(m => (m[1] ?? m[2]!).replace(/\\([`'])/g, '$1').replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, '7')).filter(s => HANGUL.test(s) && !s.startsWith('--pages')); // --pages는 명령줄 도구 전용
  assert.ok(data.length > 100, `뽑은 문장 ${data.length}개`);
  assert.deepEqual([...new Set(data)].filter(s => { const t = localizeMessage(s, 'en'); return t === null || HANGUL.test(t.replace('정답표.json', '')); }), []);
  assert.ok(thrown().length >= data.length / 2);
});

test('오류 사전의 한국어 글은 코드에 실제로 있는 문장이다', () => {
  // 안내 하나로 모은 글·화면에서만 쓰는 글은 코드에 같은 문장이 없다
  const collected = new Set(['err.unknown', 'err.badRequest', 'err.badValue', 'err.hwpBroken', 'err.fileBroken', 'err.fileTooLarge', 'err.busyTranscribe', 'eng.invalidPlain', 'eng.keyWrong', 'eng.notInstalledGuide', 'kp.format', 'chk.format',
    'note.modelRejudge', 'note.judgeNote', 'chk.kdotType', 'chk.kdotVerb']);
  const missing = MESSAGE_KEYS.filter(k => !/^(w|where|val)\./.test(k) && !collected.has(k) && !source.includes(`'${k}'`)).filter(k => { // 코드가 키로 바로 꺼내 쓰는 글은 견줄 문장이 없다
    const longest = DICT.ko[k].split(/\{\w+\}/).sort((a, b) => b.length - a.length)[0]!.trim();
    return !source.includes(longest);
  });
  assert.deepEqual(missing, []);
});

test('이어 붙인 오류·비고는 조각마다 옮기고, 이름과 답은 그대로 둔다', () => {
  assert.equal(localizeMessage('정답표.json: 대상.반이 없습니다; 1-1: 정답이 없습니다', 'en'), '정답표.json: There are no target classes; 1-1: There is no key answer');
  assert.equal(noteText('재판정: 1-1 X→O (사례), 1-2 미채점→X (정답)', 'en'), 'Re-judged: 1-1 X→O (precedent), 1-2 not graded→X (key)');
  assert.equal(noteText('모델 재판정: 1-1 X→O', 'de'), 'Vom Modell neu bewertet: 1-1 X→O');
  assert.match(noteText('명단 대조: 이름을 \'홍길둥\'(으)로 읽음, 같은 번호의 홍길동(으)로 맞춤', 'ja'), /^名簿照合: 氏名を「홍길둥」/);
  assert.equal(noteText('글씨가 흐림', 'en'), '글씨가 흐림');
  assert.equal(noteText('재판정: 1-1 X→O (사례)', 'ko'), '재판정: 1-1 X→O (사례)');
  assert.equal(localizeMessage('엑셀 파일이 다른 프로그램에서 열려 있어 쓸 수 없습니다. 닫은 뒤 다시 해 주세요', 'en'), 'the Excel file is open in another program and cannot be written. Close it and try again');
});

test('옮기지 못한 오류는 고른 언어의 안내와 원문을 함께 보인다', () => {
  for (const lang of LANGUAGE_CODES) {
    const s = errorText(new Error('처음 보는 오류'), lang);
    if (lang === 'ko') assert.equal(s, '처음 보는 오류');
    else { assert.ok(s.endsWith('처음 보는 오류'), s); assert.ok(s.length > 12); }
  }
  assert.equal(errorText('모델 출력이 양식에 맞지 않습니다: 모델 출력에 단위 누락: 1-1', 'en'), DICT.en['eng.invalidPlain']);
});
