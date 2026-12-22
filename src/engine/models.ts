import { FALLBACK_MODELS } from '../shared/ipc.js';

/** 모델 목록 조회의 시간 한도. 목록은 없어도 폴백으로 갈 수 있어 전사를 오래 붙잡지 않는다 */
export const LOOKUP_TIMEOUT_MS = 10_000;

/** 찾은 최신 모델. 앱이 켜져 있는 동안만 두고, 키마다 쓸 수 있는 모델이 달라 키별로 나눈다 */
const found = new Map<string, string>();

/**
 * 계열(opus·astra 등)을 최신 모델 id로 바꾼다. 버전까지 적은 이름(스크립트의 --model)은 그대로 쓴다.
 * 조회에 실패하거나 목록에 없으면 폴백 id. 실패는 기억하지 않아 다음 실행에서 다시 찾는다
 */
export async function latestModel(model: string, apiKey: string, find: () => Promise<string | undefined>): Promise<string> {
  const fallback = FALLBACK_MODELS[model];
  if (!fallback) return model;
  const key = `${model}|${apiKey}`;
  const hit = found.get(key);
  if (hit) return hit;
  const id = await find().catch(() => undefined); // 키·연결 오류는 바로 뒤의 본 요청이 같은 까닭으로 알린다
  if (id) found.set(key, id);
  return id ?? fallback;
}

/** '<회사>-<버전>-<계열>' 꼴의 id 가운데 버전이 가장 높은 것. 뒤에 날짜·pro·mini·preview 등이 붙은 변형은 단가와 받는 옵션이 달라 고르지 않는다 */
export function newestVersion(ids: string[], brand: string, family: string): string | undefined {
  const re = new RegExp(`^${brand}-(\\d+)(?:\\.(\\d+))?-${family}$`);
  return ids.flatMap(id => { const m = re.exec(id); return m ? [{ id, major: Number(m[1]), minor: Number(m[2] ?? 0) }] : []; })
    .sort((a, b) => b.major - a.major || b.minor - a.minor)[0]?.id;
}
