import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LANGUAGES, LANGUAGE_CODES, detectLanguage, fallbackChain, localeOf, parseLanguage } from '../src/shared/i18n.js';
import { parseSettings, SettingsStore } from '../src/main/settings.js';

test('언어 표: 11개, 코드가 겹치지 않고 fallback은 모두 표 안의 언어로 이어져 끝난다', () => {
  assert.deepEqual([...LANGUAGE_CODES], ['ko', 'en', 'ja', 'zh-CN', 'zh-TW', 'es', 'vi', 'fr', 'de', 'pt-BR', 'id']);
  assert.equal(new Set(LANGUAGES.map(l => l.nativeName)).size, 11);
  for (const l of LANGUAGES) assert.equal(Intl.getCanonicalLocales(l.bcp47)[0], l.bcp47);
  assert.deepEqual(fallbackChain('zh-TW'), ['zh-TW', 'en', 'ko']);
  assert.deepEqual(fallbackChain('en'), ['en', 'ko']);
  assert.deepEqual(fallbackChain('ko'), ['ko']);
  assert.equal(localeOf('pt-BR'), 'pt-BR');
});

test('OS 지역 코드에서 언어를 고르고, 지원하지 않으면 영어', () => {
  const cases: [string, string][] = [['ko-KR', 'ko'], ['en-GB', 'en'], ['ja', 'ja'], ['zh', 'zh-CN'], ['zh-Hans-SG', 'zh-CN'], ['zh-Hant-HK', 'zh-TW'], ['zh-TW', 'zh-TW'], ['zh_HK', 'zh-TW'],
    ['zh-Hans-HK', 'zh-CN'], ['pt-PT', 'pt-BR'], ['es-419', 'es'], ['vi-VN', 'vi'], ['fr-CA', 'fr'], ['de-AT', 'de'], ['id-ID', 'id'], ['in-ID', 'id'], ['ru-RU', 'en'], ['', 'en']];
  for (const [os, want] of cases) assert.equal(detectLanguage(os), want, os);
  assert.equal(detectLanguage(undefined), 'en');
});

test('저장된 언어: 표에 있는 코드만 받고, 없거나 모르는 값은 전처럼 한국어', () => {
  for (const c of LANGUAGE_CODES) assert.equal(parseSettings({ 언어: c }).언어, c);
  for (const bad of [undefined, 'xx', 3, 'EN']) assert.equal(parseLanguage(bad), 'ko');
});

test('첫 실행은 OS 언어를 쓰고, 이미 있는 설정은 OS 언어로 바뀌지 않는다', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'geulnun-lang-'));
  try {
    const file = path.join(dir, 'settings.json');
    assert.equal((await new SettingsStore(file, 'fr-FR').load()).언어, 'fr');
    assert.equal((await new SettingsStore(file, 'ru-RU').load()).언어, 'en');
    await writeFile(file, JSON.stringify({ 기본회전: 90 }));
    assert.equal((await new SettingsStore(file, 'fr-FR').load()).언어, 'ko');
    await writeFile(file, JSON.stringify({ 언어: 'de' }));
    assert.equal((await new SettingsStore(file, 'fr-FR').load()).언어, 'de');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
