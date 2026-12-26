import { language, type Language } from './i18n.js';
import { ko as koCore } from './locales/core/ko.js';
import { DICT, tx, type TextKey } from './text.js';

/**
 * 오류·비고처럼 이미 만들어진 한국어 문장을 화면에 보이기 직전에 다른 언어로 옮긴다.
 * core·main·engine은 한국어 문장을 던지고(기록과 저장 파일은 한국어 그대로), 사전의 한국어 글을 틀로 삼아 견준다.
 * 오류 문장을 고치거나 더하면 locales/core/ko.ts의 글도 같이 고친다(tests/messages.test.ts가 어긋남을 잡는다)
 */
const PREFIXES = /^(err|eng|kp|chk|note|where|w|val|srv)\./;
/** 사용자가 고칠 수 없는 내부 검사 문장은 뜻이 같은 안내 하나로 모은다 */
export const ALIASES: readonly (readonly [RegExp, TextKey])[] = [
  [/^(가릴 영역 값이|답 칸 변경 값이|답 칸을 찾을 (단위 목록|장 번호)가?이?|되돌릴 (사례 목록|판정 값|판정 목록)이|문항별 검토 요청이|알림 글이|열 매핑 정보가|이전 사례가|쪽 번호 목록이|판정 값이|학생 정보가|IP 주소가) 잘못되었습니다$/, 'err.badRequest'],
  [/^(같은 사례가 두 번|같은 장의 같은 단위가 두 번) 들어 있습니다$|^같은 장을 서로 다르게 정한 요청입니다$|^단위가 없습니다$|^되돌릴 판정의 단위가 사례와|^문항 번호가 정수가 아닙니다$|^사례의 판정은 O 또는 X/, 'err.badRequest'],
  [/^(세트 폴더 이름|지문)이 글자가 아닙니다$|^알림 제목이 비었습니다$|^(응답|확인) 값은 true\/false여야 합니다$|^올바른 JSON 요청이|^요청 크기가|^잘못된 (시험실 상태입니다|장 번호)|^정할 장이 없습니다$/, 'err.badRequest'],
  [/^선택할 수 없는 IP|^CLI 프로필이 아닙니다$|^허용되지 않은 주소$|는 (정량|정성) 단위라 |^프로필 id가 겹칩니다|^규칙 버전 이름이|^요청한 경로를/, 'err.badRequest'],
  [/^page가 없거나|^비고는 목록이어야|^식별확신 값이|^이름은 글자여야|^정답표에 없는 단위 |^확인(단위|완료)는|은 숫자여야 함 |의 답은 글자여야 함|의 응답 값이 true|의 판정 값이 잘못됨|에 id 없는 항목이 있음$|가 두 번 나옴$|이 목록이 아님$|^응답이 비어 있습니다$/, 'err.badValue'],
  [/^JSON을 읽을 수 없습니다/, 'err.jsonRead'],
  [/^(hwp|hwpx|zip) .*너무 (큽니다|많습니다)/, 'err.fileTooLarge'],
  [/^hwp (파일(이|의|에) |형식\(OLE|FileHeader|본문을 풀지)/, 'err.hwpBroken'],
  [/^zip |^hwpx 안에 본문|^docx 안에 본문/, 'err.fileBroken'],
  [/^전사가 실행 중입니다\./, 'err.busyTranscribe'],
  [/^수정 지시가 비었습니다$/, 'err.reviseEmpty'],
  [/^전사 파일이 하나도 없음$/, 'err.noTranscripts'],
  [/^온라인 시험 링크 형식이/, 'err.linkBroken'],
  [/^구글 설문지 구조를/, 'err.formRead'],
  [/^(정량|정성)이 목록이 아닙니다$|^대상\.반은 숫자 목록|(허용|핵심)은 글자 목록이어야|^채점규칙(은|\.)|^사례는 목록이어야|^사례 \d+: (판정은|답이|묶음)|(이름가림|신원가림) 영역이|^(노력|전사방식) 값이|^답영역|순서무관 값은 true/, 'kp.format'],
  [/^(문항 목록|변형버전|생성정보)/, 'chk.format'],
];
/** 값의 자리 이름이 조금 다르거나 줄여 쓴 문장 */
const EXTRA: readonly (readonly [string, TextKey])[] = [
  ["프로필 '{name}'에 API 키가 없습니다", 'err.keyMissing'],
  ['API 키가 틀리거나 권한이 없음: {detail}', 'eng.keyWrong'],
  ['{unit} {from}→{to}', 'note.change'],
  ['{what}이 다른 프로그램에서 열려 있어 저장할 수 없습니다', 'err.fileLocked'],
];
/** 이 자리의 값은 그 자체가 우리 문장이라 한 번 더 옮긴다. 이름·답처럼 사용자 자료인 자리는 그대로 둔다 */
const NESTED = new Set(['detail', 'why', 'what', 'from', 'to', 'type', 'where', 'col', 'unit']);

const HANGUL = /[가-힣]/;
interface Template { key: TextKey; re: RegExp; names: string[] }
let exact: Map<string, TextKey> | null = null;
let templates: Template[] = [];

function compile(text: string, key: TextKey): Template {
  const names: string[] = [];
  const src = text.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_, n: string) => { names.push(n); return '(.+?)'; });
  return { key, re: new RegExp(`^${src}$`, 's'), names };
}
function load(): Map<string, TextKey> {
  if (exact) return exact;
  exact = new Map();
  const entries = (Object.entries(DICT.ko) as [TextKey, string][])
    .filter(([k]) => PREFIXES.test(k) || (k.startsWith('unit.') && !k.startsWith('unit.tip.')) || k.startsWith('verdict.')
      || ['review.grade', 'review.class', 'review.number', 'review.name'].includes(k));
  const slotted: (readonly [string, TextKey])[] = [...EXTRA];
  for (const [k, s] of entries) if (s.includes('{')) slotted.push([s, k]); else if (!exact.has(s)) exact.set(s, k);
  // 글자가 많은 틀부터 견주어 '{what}을 쓰지 못했습니다' 같은 넓은 틀이 먼저 걸리지 않게 한다
  const weight = (s: string) => s.replace(/\{\w+\}/g, '').length;
  templates = slotted.sort((a, b) => weight(b[0]) - weight(a[0])).map(([s, k]) => compile(s, k));
  return exact;
}

/** 옮길 수 없으면 null(부른 쪽이 원문을 보일지 정한다). 한국어면 그대로 돌려준다 */
export function localizeMessage(s: string, lang: Language = language()): string | null {
  if (lang === 'ko') return s;
  const text = s.trim();
  const plain = load();
  const same = plain.get(text) ?? plain.get(`${text}.`);
  if (same) return tx(lang, same);
  // 여러 문제를 '; '로 이은 문장. 한 조각이라도 옮겨지면 나머지는 원문을 둔다
  if (text.includes('; ')) {
    const parts = text.split('; ').map(p => [p, localizeMessage(p, lang)] as const);
    if (parts.some(([, t]) => t !== null)) return parts.map(([p, t]) => t ?? p).join('; ');
  }
  for (const { key, re, names } of templates) {
    const m = re.exec(text);
    if (!m) continue;
    const vars: Record<string, string> = {};
    let unknown = false;
    names.forEach((n, i) => {
      const v = m[i + 1]!;
      const t = NESTED.has(n) ? localizeList(v, lang) : v;
      if (t === null) unknown = true;
      vars[n] = t ?? v;
    });
    // 모델 출력 검사의 세부 문장은 개발자용이라, 옮기지 못하면 안내만 보인다
    if (key === 'eng.invalid' && unknown) return tx(lang, 'eng.invalidPlain');
    const out = tx(lang, key, vars);
    return 'why' in vars ? out : out.replace(/\s*[(（]\{why\}[)）]/, ''); // 까닭 없는 바뀜 줄('1-1 X→O')
  }
  for (const [re, key] of ALIASES) if (re.test(text)) return tx(lang, key);
  const cut = text.indexOf(': '); // '파일 이름: 까닭'
  if (cut > 0) {
    const head = text.slice(0, cut), tail = text.slice(cut + 2);
    const rest = localizeMessage(tail, lang), known = localizeMessage(head, lang);
    // 앞도 못 옮기고 뒤도 그대로면('모델 출력에 단위 누락: 1-1') 옮긴 것이 아니다
    if (rest !== null && (known !== null || rest !== tail)) return `${known ?? head}: ${rest}`;
  }
  return HANGUL.test(text) ? null : s;
}

/** 자리 값: 통째로 옮기고, 안 되면 ', '로 이은 목록으로 본다('1-1 X→O (사례), 1-2 …') */
function localizeList(v: string, lang: Language): string | null {
  const whole = v.includes(', ') ? null : localizeMessage(v, lang);
  if (whole !== null) return whole;
  const parts = v.split(', ').map(p => localizeMessage(p, lang));
  return parts.every(p => p !== null) ? parts.join(', ') : localizeMessage(v, lang);
}

/** 화면에 보일 오류 한 줄. 옮기지 못한 한국어 문장은 고른 언어의 안내를 앞에 붙인다 */
export function errorText(e: unknown, lang: Language = language()): string {
  const s = e instanceof Error ? e.message : String(e);
  return localizeMessage(s, lang) ?? tx(lang, 'err.unknown', { detail: s });
}

/** 비고·주의처럼 여러 말이 섞이는 글. 옮기지 못한 것은 적힌 그대로 보인다 */
export const noteText = (s: string, lang: Language = language()): string => localizeMessage(s, lang) ?? s;

/** 오류 문장의 틀로 쓰는 한국어 글(어긋남 검사용) */
export const MESSAGE_KEYS = (Object.keys(koCore) as (keyof typeof koCore)[]).filter(k => PREFIXES.test(k));
