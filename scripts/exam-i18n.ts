/** 온라인 응시 페이지의 언어 파일(docs/exam/i18n.js)을 사전에서 만든다: npm run build 뒤 node dist/scripts/exam-i18n.js */
import { writeFileSync } from 'node:fs';
import { examI18nJs } from '../src/core/online-exam.js';

writeFileSync('docs/exam/i18n.js', examI18nJs(), 'utf-8');
