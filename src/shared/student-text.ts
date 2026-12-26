import type { Language } from './i18n.js';
import { DICT, tx, type TextKey } from './text.js';

const PLAIN = ['review.grade', 'review.class', 'review.number', 'review.name', 'review.classN'];
const KEYS = Object.keys(DICT.ko).filter(k => /^(stu|unit|stim|verdict)\.[^.]+$/.test(k) || PLAIN.includes(k)) as TextKey[];

/** 학생 응시 화면이 쓰는 글만 뽑는다. 로컬 시험실은 페이지에 심고, 온라인 페이지는 docs/exam/i18n.js로 받는다 */
export const studentText = (lang: Language): Record<string, string> => Object.fromEntries(KEYS.map(k => [k, tx(lang, k)]));

/** 학생 화면 글꼴. 한자권은 같은 한자도 나라마다 자형이 달라 언어별 글꼴을 앞에 둔다 */
export const FONT_CSS = `:lang(ja) body { font-family: system-ui, "Yu Gothic UI", "Hiragino Sans", "Noto Sans JP", Meiryo, sans-serif; }
  :lang(zh-CN) body { font-family: system-ui, "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif; }
  :lang(zh-TW) body { font-family: system-ui, "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif; }
  :lang(en) body, :lang(es) body, :lang(vi) body, :lang(fr) body, :lang(de) body, :lang(pt-BR) body, :lang(id) body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Malgun Gothic", sans-serif; }`;
