import test from 'node:test';
import assert from 'node:assert/strict';
import { DICT, setLanguage, t, type Key } from '../src/renderer/lib/i18n.js';
import { LANGUAGE_CODES } from '../src/shared/i18n.js';

const HANGUL = /[가-힣]/;
const OTHERS = LANGUAGE_CODES.filter(l => l !== 'ko');
const slots = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
const keys = Object.keys(DICT.ko) as Key[];
// 언어 고르기 줄은 두 말을 함께 적고, 나머지 둘은 파일에 적힌 한국어 값을 그대로 가리킨다
const KOREAN_OK = new Set<string>(['settings.language', 'kp.semester', 'err.keyFileMissing']);

for (const lang of OTHERS) test(`사전 ${lang}: 키가 한국어와 같고, 빈 글이 없고, 치환 자리가 같고, 한글이 없다`, () => {
  assert.ok(keys.length > 1500, `키 ${keys.length}개`);
  assert.deepEqual(Object.keys(DICT[lang]).sort(), [...keys].sort());
  assert.deepEqual(keys.filter(k => !DICT[lang][k].trim()), []);
  assert.deepEqual(keys.filter(k => slots(DICT[lang][k]).join() !== slots(DICT.ko[k]).join()), []);
  assert.deepEqual(keys.filter(k => HANGUL.test(DICT[lang][k]) && !KOREAN_OK.has(k)), []);
});

for (const lang of OTHERS.filter(l => l !== 'en')) test(`사전 ${lang}: 영어를 베낀 문장이 없다`, () => {
  // 낱말 셋 이상인 글이 영어와 같으면 번역하지 않은 것이다. 짧은 글은 Name·PDF처럼 같을 수 있어 비율로 본다
  const words = (s: string) => s.replace(/\{\w+\}/g, '').match(/\p{L}{2,}/gu)?.length ?? 0;
  const same = keys.filter(k => DICT[lang][k] === DICT.en[k]);
  assert.deepEqual(same.filter(k => words(DICT.en[k]) >= 4), []);
  assert.ok(same.length / keys.length < 0.05, `영어와 같은 글 ${same.length}개`);
});

test('t(): 기본은 한국어, 값 치환, 언어 전환', () => {
  assert.equal(t('app.tab.key'), '문항 설정');
  assert.equal(t('run.pagesSaved', { from: 'p08', to: 'p23' }), 'p08~p23 저장했습니다');
  setLanguage('en');
  try {
    assert.equal(t('app.tab.key'), 'Questions');
    assert.equal(t('review.checked', { done: 3, total: 10 }), 'Checked 3/10');
    assert.equal(t('key.rejudgeConfirm', { n: 16 }), 'The key changed. Re-judge the existing 16 pages by exact text?');
  } finally { setLanguage('ko'); }
});
