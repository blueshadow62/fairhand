import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';
import { parseKey } from '../src/core/key.js';
import { ApiProvider, MAX_TOKENS, REQUEST_TIMEOUT_MS, buildRequest, classifyApiError } from '../src/engine/api.js';
import { EngineError, transcribeRequest, withRetry } from '../src/engine/provider.js';
import { loadRules } from '../src/engine/rules.js';

const key = parseKey(readFileSync(new URL('../../tests/fixtures/세트샘플/정답표.json', import.meta.url), 'utf-8'));
const rules = await loadRules();
const input = { imageJpegBase64: 'AAAA', key, rules, page: 2, effort: 'high' as const };
const out = { page: 2, grade: 3, class: 1, number: 2, name: null, id_confidence: '추정', quant: [{ id: '1-1', answer: '', verdict: '빈칸' }, { id: '3-1', answer: '', verdict: '빈칸' }], qual: [{ id: 'E1', responded: false, answer: '' }], notes: ['번호 흐림'] };
const fakeClient = (reply: any) => {
  const calls: any[] = [];
  return { calls, client: { models: { list: async () => ({ data: [] }) }, beta: { messages: { create: async (p: any) => { calls.push(p); if (reply instanceof Error) throw reply; return reply; } } } } };
};

test('buildRequest: 모델·스키마·그림·effort·fallbacks', () => {
  const r = buildRequest(transcribeRequest(input)) as any;
  assert.equal(r.model, 'claude-opus-5-6');
  assert.equal(r.max_tokens, MAX_TOKENS);
  assert.ok(MAX_TOKENS >= 32000); // 손글씨 장 하나가 생각을 포함해 3만 토큰 가까이 쓴다(2026-11-08)
  assert.equal(r.output_config.effort, 'high');
  assert.equal(r.output_config.format.type, 'json_schema');
  assert.deepEqual(r.output_config.format.schema.properties.quant.items.properties.id.enum, ['1-1', '3-1']);
  assert.deepEqual(r.messages[0].content[0], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } });
  assert.deepEqual(r.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(r.fallbacks, 'default');
  assert.equal(r.thinking, undefined); assert.equal(r.temperature, undefined);
  assert.ok(typeof r.system === 'string' && r.system.includes('## 학생 식별'));
});

test('ApiProvider: 첫 text 블록을 JSON으로 읽고 토큰 수를 돌려준다', async () => {
  const f = fakeClient({ stop_reason: 'end_turn', model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(out) }], usage: { input_tokens: 1234, output_tokens: 321 } });
  const r = await new ApiProvider({ client: f.client }).transcribe(input, new AbortController().signal);
  assert.deepEqual(r.output, out); assert.equal(r.inputTokens, 1234); assert.equal(r.outputTokens, 321); assert.equal(r.model, 'claude-opus-5-5');
  assert.equal(f.calls.length, 1);
});

test('ApiProvider: 거절·텍스트 없음·JSON 아님', async () => {
  const sig = new AbortController().signal;
  await assert.rejects(new ApiProvider({ client: fakeClient({ stop_reason: 'refusal', content: [], usage: {} }).client }).transcribe(input, sig), (e: unknown) => e instanceof EngineError && e.kind === 'refusal');
  await assert.rejects(new ApiProvider({ client: fakeClient({ stop_reason: 'end_turn', content: [], usage: {} }).client }).transcribe(input, sig), (e: unknown) => e instanceof EngineError && e.kind === 'invalid-output');
  await assert.rejects(new ApiProvider({ client: fakeClient({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{깨짐' }], usage: {} }).client }).transcribe(input, sig), (e: unknown) => e instanceof EngineError && e.kind === 'invalid-output');
});

test('ApiProvider: 길이 한도에 걸려 잘린 답은 다시 묻지 않는 오류로, 요청마다 시간 한도를 준다(SDK의 긴 요청 막기를 피함)', async () => {
  const cut = fakeClient({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"page": 2, "quant": [' }], usage: { output_tokens: MAX_TOKENS } });
  await assert.rejects(new ApiProvider({ client: cut.client }).transcribe(input, new AbortController().signal),
    (e: unknown) => e instanceof EngineError && e.kind === 'other' && /길이 한도/.test(e.message));
  const opts: any[] = [];
  const ok = { models: { list: async () => ({ data: [] }) }, beta: { messages: { create: async (_p: any, o: any) => { opts.push(o); return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(out) }], usage: {} }; } } } };
  await new ApiProvider({ client: ok }).transcribe(input, new AbortController().signal);
  assert.equal(opts[0].timeout, REQUEST_TIMEOUT_MS);
});

test('ApiProvider: 응답 도중 연결이 끊기면 withRetry 횟수만큼만 보낸다(SDK가 따로 다시 보내지 않는다)', async () => {
  let posts = 0;
  const server = http.createServer((q, s) => {
    q.resume();
    if (q.method === 'GET') { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{"data":[]}'); return; } // 모델 목록 조회
    posts++;
    s.writeHead(200, { 'content-type': 'application/json', 'content-length': 100 });
    s.write('{', () => s.destroy());
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  try {
    const p = new ApiProvider({ client: new Anthropic({ apiKey: 'fake', baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }) });
    const { signal } = new AbortController();
    await assert.rejects(withRetry(() => p.transcribe(input, signal), signal, [1, 1, 1]), (e: unknown) => e instanceof EngineError && e.kind === 'network');
    assert.equal(posts, 4);
  } finally { server.closeAllConnections(); server.close(); }
});

test('ApiProvider: 잠깐의 서버 장애(502)는 withRetry가 다시 보내 성공한다', async () => {
  let n = 0;
  const client = { models: { list: async () => ({ data: [] }) }, beta: { messages: { create: async () => {
    if (++n === 1) throw Object.assign(new Error('502 Bad gateway'), { status: 502 });
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(out) }], usage: {} };
  } } } };
  const p = new ApiProvider({ client }), { signal } = new AbortController();
  assert.deepEqual((await withRetry(() => p.transcribe(input, signal), signal, [1, 1, 1])).output, out);
  assert.equal(n, 2);
});

test('classifyApiError: 상태 코드별 종류', () => {
  const withStatus = (status: number) => Object.assign(new Error(`status ${status}`), { status });
  assert.equal(classifyApiError(withStatus(401)).kind, 'signed-out');
  assert.equal(classifyApiError(withStatus(429)).kind, 'rate-limit');
  assert.equal(classifyApiError(withStatus(403)).kind, 'signed-out');
  for (const s of [409, 500, 502, 503, 520, 529]) assert.equal(classifyApiError(withStatus(s)).kind, 'overloaded', String(s));
  for (const s of [408, 504]) assert.equal(classifyApiError(withStatus(s)).kind, 'timeout', String(s));
  assert.equal(classifyApiError(withStatus(400)).kind, 'other');
  assert.equal(classifyApiError(Object.assign(new Error('Connection error.'), { name: 'APIConnectionError' })).kind, 'network');
  assert.equal(classifyApiError(Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' })).kind, 'timeout');
});

test('ApiProvider: 키도 client도 없으면 signed-out', async () => {
  await assert.rejects(new ApiProvider({}).transcribe(input, new AbortController().signal), (e: unknown) => e instanceof EngineError && e.kind === 'signed-out');
});

test('buildRequest: 그림 없는 요청은 text 블록만, system은 그대로', () => {
  const r = buildRequest({ system: 'S', user: 'U', schema: { type: 'object' }, effort: 'medium' });
  assert.equal(r.system, 'S');
  assert.deepEqual(r.messages[0]!.content, [{ type: 'text', text: 'U' }]);
  assert.equal((r.output_config as any).effort, 'medium');
});

test('buildRequest: images[]가 모두 image 블록으로', () => {
  const r = buildRequest({ system: 'S', user: 'U', images: ['A', 'B'], schema: { type: 'object' }, effort: 'high' });
  assert.deepEqual((r.messages[0]!.content as any[]).map(c => c.type), ['image', 'image', 'text']);
});

test('buildRequest: 모델 인수가 요청의 model이 된다', () => {
  assert.equal(buildRequest({ system: 'S', user: 'U', schema: { type: 'object' }, effort: 'medium' }, 'claude-sonnet-5-5').model, 'claude-sonnet-5-5');
  assert.equal(buildRequest({ system: 'S', user: 'U', schema: { type: 'object' }, effort: 'medium' }).model, 'claude-opus-5-6');
});
