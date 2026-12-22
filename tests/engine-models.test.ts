import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiProvider } from '../src/engine/api.js';
import { GEMINI_API, GeminiProvider, testGeminiKey, type FetchLike } from '../src/engine/gemini.js';
import { latestModel, newestVersion } from '../src/engine/models.js';
import { OPENAI_API, OpenAIProvider, testOpenAIKey } from '../src/engine/openai.js';
import type { StructuredRequest } from '../src/engine/provider.js';
import { FALLBACK_MODELS, modelFamily } from '../src/shared/ipc.js';

const REQ: StructuredRequest = { system: 'S', user: 'U', schema: { type: 'object' }, effort: 'medium' };
const sig = () => new AbortController().signal;

/** GET(모델 목록·모델 정보)과 POST(답)를 갈라 답하는 가짜 fetch */
function fakeFetch(list: { status: number; body: unknown }, answer: unknown) {
  const calls: { url: string; method: string; body?: any }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body && JSON.parse(init.body) });
    const r = init.method === 'GET' ? list : { status: 200, body: answer };
    return { ok: r.status === 200, status: r.status, json: async () => r.body };
  };
  return { f, calls, posts: () => calls.filter(c => c.method === 'POST'), gets: () => calls.filter(c => c.method === 'GET') };
}
const openaiAnswer = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{}' }] }] };
const geminiAnswer = { candidates: [{ content: { parts: [{ text: '{}' }] }, finishReason: 'STOP' }] };

test('modelFamily: 버전이 든 옛 저장 값도 계열로 읽고, 그 종류에 없는 모델은 버린다', () => {
  assert.equal(modelFamily('cli', 'claude-opus-5-5'), 'opus');
  assert.equal(modelFamily('api', 'claude-sonnet-5-5'), 'sonnet');
  assert.equal(modelFamily('api', 'sonnet'), 'sonnet');
  assert.equal(modelFamily('openai', 'gpt-6.1-sol'), 'sol');
  assert.equal(modelFamily('gemini', 'gemini-3.8-flash'), 'flash');
  assert.equal(modelFamily('openai', 'claude-opus-5-5'), undefined);
  assert.equal(modelFamily('openai', 'gpt-6-solar'), undefined); // 낱말 일부만 같은 이름
  assert.equal(modelFamily('codex', 'gpt-6.1-sol'), undefined);
  assert.equal(modelFamily('api', undefined), undefined);
});

test('newestVersion: 버전은 숫자로 견주고, 날짜판·변형(pro·mini·preview)은 고르지 않는다', () => {
  assert.equal(newestVersion(['gpt-6.9-sol', 'gpt-6.10-sol', 'gpt-6-sol'], 'gpt', 'sol'), 'gpt-6.10-sol');
  assert.equal(newestVersion(['gpt-6.3-astra', 'gpt-7-astra', 'gpt-8-astra-pro', 'gpt-9-astra-2027-01-01', 'gpt-9-sol'], 'gpt', 'astra'), 'gpt-7-astra');
  assert.equal(newestVersion(['gemini-4-flash-lite', 'gemini-4-flash-preview'], 'gemini', 'flash'), undefined);
});

test('latestModel: 찾은 값은 키·계열마다 기억하고, 실패는 폴백을 쓰되 기억하지 않는다. 버전까지 적은 이름은 조회하지 않는다', async () => {
  let n = 0;
  const ok = async () => { n++; return 'claude-opus-9'; };
  assert.equal(await latestModel('opus', 'key-1', async () => { throw new Error('403'); }), FALLBACK_MODELS.opus);
  assert.equal(await latestModel('opus', 'key-1', ok), 'claude-opus-9'); // 실패 뒤에는 다시 찾는다
  assert.equal(await latestModel('opus', 'key-1', ok), 'claude-opus-9');
  assert.equal(n, 1);
  assert.equal(await latestModel('opus', 'key-2', async () => undefined), FALLBACK_MODELS.opus); // 다른 키는 따로, 목록에 없으면 폴백
  assert.equal(await latestModel('claude-opus-5-5', 'key-1', ok), 'claude-opus-5-5');
  assert.equal(n, 1);
});

test('ApiProvider: 계열이 같은 active 모델 중 가장 최근 것으로 보내고, 여러 장을 함께 보내도 한 번만 조회한다', async () => {
  const sent: string[] = [], asked: any[] = [];
  const data: any[] = [
    { id: 'claude-sonnet-6', line: 'sonnet', lifecycle: 'active', created_at: '2027-03-01T00:00:00Z' },
    { id: 'claude-opus-7', line: 'opus', lifecycle: 'deprecated', created_at: '2027-02-01T00:00:00Z' },
    { id: 'claude-opus-5-6', line: 'opus', lifecycle: 'active', created_at: '2026-12-01T00:00:00Z' },
    { id: 'claude-opus-6', line: 'opus', lifecycle: 'active', created_at: '2027-01-01T00:00:00Z' }];
  const client = {
    models: { list: async (p: any) => { asked.push(p); return { data }; } },
    beta: { messages: { create: async (p: any) => { sent.push(p.model); return { content: [{ type: 'text', text: '{}' }] }; } } } };
  const p = new ApiProvider({ apiKey: 'api-latest', client, model: 'opus' });
  const rs = await Promise.all([p.complete(REQ, sig()), p.complete(REQ, sig()), p.complete(REQ, sig())]);
  assert.deepEqual(sent, ['claude-opus-6', 'claude-opus-6', 'claude-opus-6']);
  assert.equal(rs[0]!.model, 'claude-opus-6');
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].lifecycle, ['active']);
});

test('ApiProvider: 조회에 실패하면 폴백 모델로 보내고, 조회 중 중단하면 보내지 않는다', async () => {
  const sent: string[] = [];
  const beta = { messages: { create: async (p: any) => { sent.push(p.model); return { content: [{ type: 'text', text: '{}' }] }; } } };
  await new ApiProvider({ apiKey: 'api-fail', client: { beta, models: { list: async () => { throw Object.assign(new Error('x'), { status: 403 }); } } }, model: 'sonnet' }).complete(REQ, sig());
  assert.deepEqual(sent, ['claude-sonnet-5-6']);
  const ac = new AbortController();
  const p = new ApiProvider({ apiKey: 'api-abort', client: { beta, models: { list: async () => { ac.abort(); throw new Error('aborted'); } } } });
  await assert.rejects(p.complete(REQ, ac.signal), (e: any) => e.kind === 'cancelled');
  assert.equal(sent.length, 1);
});

test('OpenAIProvider: /models에서 계열의 최신 모델을 찾아 보내고, 세션 안에서는 다시 조회하지 않는다. 실패하면 폴백', async () => {
  const x = fakeFetch({ status: 200, body: { data: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-7.1-sol' }, { id: 'gpt-8-sol-mini' }, { id: 'gpt-9-astra' }] } }, openaiAnswer);
  for (let i = 0; i < 2; i++) await new OpenAIProvider({ apiKey: 'oa-latest', model: 'sol', fetch: x.f }).complete(REQ, sig());
  assert.deepEqual(x.gets().map(c => c.url), [`${OPENAI_API}/models`]);
  assert.deepEqual(x.posts().map(c => c.body.model), ['gpt-7.1-sol', 'gpt-7.1-sol']);
  for (const [model, want] of [['astra', 'gpt-6.3-astra'], ['sol', 'gpt-6.2-sol']] as const) {
    const bad = fakeFetch({ status: 403, body: null }, openaiAnswer);
    await new OpenAIProvider({ apiKey: 'oa-fail', model, fetch: bad.f }).complete(REQ, sig());
    assert.equal(bad.posts()[0]!.body.model, want);
  }
});

test('GeminiProvider: /models에서 답을 만들 수 있는 최신 모델을 찾아 그 주소로 보내고, 실패하면 폴백', async () => {
  const gen = ['generateContent', 'countTokens'];
  const x = fakeFetch({ status: 200, body: { models: [
    { name: 'models/gemini-4-argon', supportedGenerationMethods: gen }, { name: 'models/gemini-4.5-argon', supportedGenerationMethods: gen },
    { name: 'models/gemini-5-argon', supportedGenerationMethods: ['embedContent'] }, { name: 'models/gemini-6-argon-preview', supportedGenerationMethods: gen }] } }, geminiAnswer);
  for (let i = 0; i < 2; i++) await new GeminiProvider({ apiKey: 'gm-latest', model: 'argon', fetch: x.f }).complete(REQ, sig());
  assert.equal(x.gets().length, 1);
  assert.match(x.gets()[0]!.url, /\/v1beta\/models\?pageSize=1000$/);
  assert.deepEqual(x.posts().map(c => c.url), Array(2).fill(`${GEMINI_API}/models/gemini-4.5-argon:generateContent`));
  const bad = fakeFetch({ status: 500, body: null }, geminiAnswer);
  await new GeminiProvider({ apiKey: 'gm-fail', model: 'flash', fetch: bad.f }).complete(REQ, sig());
  assert.equal(bad.posts()[0]!.url, `${GEMINI_API}/models/${FALLBACK_MODELS.flash}:generateContent`);
});

test('연결 확인: 실제로 쓸 최신 모델의 정보를 읽는다', async () => {
  const oa = fakeFetch({ status: 200, body: { data: [{ id: 'gpt-7-astra' }] } }, null);
  assert.equal((await testOpenAIKey('oa-test', undefined, oa.f)).ok, true);
  assert.equal(oa.calls.at(-1)!.url, `${OPENAI_API}/models/gpt-7-astra`);
  const gm = fakeFetch({ status: 200, body: { models: [{ name: 'models/gemini-5-flash', supportedGenerationMethods: ['generateContent'] }] } }, null);
  assert.equal((await testGeminiKey('gm-test', 'flash', gm.f)).ok, true);
  assert.equal(gm.calls.at(-1)!.url, `${GEMINI_API}/models/gemini-5-flash`);
});
