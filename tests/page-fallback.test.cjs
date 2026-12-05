const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '..', 'web-ai-adapter.js'), 'utf8');
const body = src.slice(src.indexOf('// <pure:extractResponseFromPageText>'), src.indexOf('// </pure:extractResponseFromPageText>'));
const extract = new Function(body + '; return extractResponseFromPageText;')();
global.YTS_RTL = new Set(['fa']);
const ai = require('../ai.js');

const prompt = 'You are a translator.\n\nBEGIN_SOURCE_SRT\n1\n00:00:00,000 --> 00:00:02,500\nHello there\n\n2\n00:00:02,500 --> 00:00:05,000\nWorld\nEND_SOURCE_SRT\n\nIMPORTANT: Do not add a preface or markdown fences.';
const rows = [{ id: 1, index: 0, startMs: 0, endMs: 2500, text: 'Hello there', protectedItems: [] }, { id: 2, index: 1, startMs: 2500, endMs: 5000, text: 'World', protectedItems: [] }];
const marker = ai.aiSubtitleCompletionMarker(rows, 'TRANSLATION');
const reply = '1\n00:00:00,000 --> 00:00:02,500\nسلام\n\n2\n00:00:02,500 --> 00:00:05,000\nدنیا\n\n' + marker;
const footer = '\nChatGPT can make mistakes. Check important info.';

// پاسخ هنوز شروع نشده: فقط پرامپت کاربر روی صفحه است → هیچ‌چیز (متن مبدأ نباید ترجمه حساب شود)
assert.equal(extract('You said:\n' + prompt + '\nChatGPT said:\n', 1), '');
// پرامپت کاربر کوتاه‌شده (collapsed) و پاسخ در حال تولید
const partial = extract('You said:\nYou are a translator…\nChatGPT said:\n1\n00:00:00,000 --> 00:00:02,500\nسلام\n\n2\n00:00:02,500 --> 00:00:05,000\nدنی', 1);
assert.match(partial, /^1\n00:00:00,000/);
// پاسخ کامل پس از پرامپت کامل
const full = extract('You said:\n' + prompt + '\nChatGPT said:\n' + reply + footer, 1);
assert.ok(full.startsWith('1\n00:00:00,000 --> 00:00:02,500\nسلام'));
const ex = ai.aiExtractTranslatedCues(full, rows, marker, 'fa', {});
assert.equal(ex.accepted.length, 2); assert.equal(ex.markerSeen, true);
assert.equal(ex.accepted[1].text, 'دنیا', 'متن فوتر بعد از نشانگر حذف می‌شود');
// ارقام فارسی در سرآیند و متن حفظ می‌شود
const fa = extract('x\n۱\n۰۰:۰۰:۰۰,۰۰۰ --> ۰۰:۰۰:۰۲,۵۰۰\nمتن ۱۲۳\n', 1);
assert.match(fa, /متن ۱۲۳/);
console.log('page-fallback: all assertions passed');
