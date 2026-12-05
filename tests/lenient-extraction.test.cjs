// v1.16 — per-cue tolerant extraction, immediate commit, targeted repair, and adapter completion detection.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
global.YTS_RTL = new Set(['fa', 'ar', 'ur']);
const ai = require('../ai.js');

/* ---------- 1) پارسر مقاوم ---------- */
{
  const marker = 'YTSUB_TRANSLATION_COMPLETE_1_3_3_abcdef12';
  const raw = 'Here is the translation:\n```srt\nCopy code\n۱\n00:00:00,000 --> 00:00:01,000\nسلام\n\n۲\n00:00:09,000 --> 00:00:09,500\nدنیا\n\n3\n00:00:03,000 --> 00:00:04,000\nخداحافظ\n```\nYTSUB_ TRANSLATION_COMPLETE_1_3_3_ abcdef12\nCopy';
  const parsed = ai.aiParseSrtLenient(raw, marker);
  assert.equal(parsed.markerSeen, true, 'marker mangled by the chat UI is still found');
  assert.deepEqual(parsed.entries.map((e) => e.id), [1, 2, 3], 'Persian digits, preamble and fences are tolerated');
  assert.equal(parsed.entries[2].text, 'خداحافظ', 'fence / marker / UI junk are stripped from the last cue');
  assert.throws(() => ai.aiParseSrtLenient('no srt here', marker), /SRT/);
}

/* ---------- 2) ترتیب نشانه‌ها آزاد است؛ نشانه‌ی ازدست‌رفته «خراب» محسوب می‌شود ---------- */
{
  const g = ai.aiProtectSubtitleCue('Use MIT and API here.', 5, '');
  assert.equal(g.protectedItems.length, 2);
  const [t1, t2] = g.protectedItems.map((x) => x.token);
  const swapped = ai.aiRestoreMarkersTolerant(`اینجا ${t2} و ${t1} را به کار ببر`, g.protectedItems, 'fa', 5);
  assert.equal(swapped.ok, true, 'reordered markers are legitimate in RTL target sentences');
  assert.match(swapped.text, /API/); assert.match(swapped.text, /MIT/);
  const lost = ai.aiRestoreMarkersTolerant(`اینجا ${t1} را به کار ببر`, g.protectedItems, 'fa', 5);
  assert.equal(lost.ok, false, 'a dropped marker is flagged');
  const spaced = ai.aiRestoreMarkersTolerant(`${t1.replace(/_/g, ' ')} و ${t2}`, g.protectedItems, 'fa', 5);
  assert.equal(spaced.ok, true, 'markers re-spaced by the model are canonicalised');
}

/* ---------- 3) شبیه‌سازی کامل با ارائه‌دهنده ---------- */
function setup(respond) {
  const log = [];
  global.chrome = { storage: { local: { get: async (k) => (k === 'ai_cfg' ? { ai_cfg: { provider: 'gemini', gemini: { key: 'k', model: 'gemini-flash-latest' } } } : {}) } } };
  global.fetch = async (_url, options) => {
    const prompt = JSON.parse(options.body).contents[0].parts[0].text;
    const src = prompt.match(/BEGIN_SOURCE_SRT\n([\s\S]*?)\nEND_SOURCE_SRT/)[1];
    const marker = prompt.match(/nothing after it: (YTSUB_[A-Z_]+_\d+_\d+_\d+_[a-f0-9]+)/i)[1];
    const rows = ai.aiParseSrtLenient(src, '').entries;
    log.push({ ids: rows.map((r) => r.id), marker, src });
    const text = respond(log.length, rows, marker, src);
    return { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] }) };
  };
  return log;
}
const mkDoc = (texts) => ({ sourceLanguage: 'en', cues: texts.map((text, i) => ({ id: i + 1, startMs: i * 2000, endMs: i * 2000 + 1500, text })) });
const opts = (extra) => Object.assign({ sourceLang: 'en', targetLang: 'fa', quality: 'balanced', profile: { domain: 'general' } }, extra);
const fmt = (id, body, t = '00:00:00,000 --> 00:00:00,001') => `${id}\n${t}\n${body}`;

(async () => {
  // الف) پاسخ کثیف ولی کامل: یک درخواست، همه‌ی کپشن‌ها، زمان‌ها از منبع
  {
    const log = setup((_n, rows, marker) => 'Sure!\n```srt\n' + rows.map((r) => fmt(r.id, 'ترجمه ' + r.id, '99:99:99,999 --> 99:99:99,999')).join('\n\n') + '\n```\n' + marker.replace(/_/g, ' _'));
    const batches = [];
    const res = await ai.aiTranslateSubtitleDocument(mkDoc(['a one', 'b two', 'c three', 'd four']), opts({ onCues: (x) => batches.push(x) }));
    assert.equal(log.length, 1, 'no resend when the response is merely messy');
    assert.equal(res.complete, true);
    assert.deepEqual(res.translations, ['ترجمه 1', 'ترجمه 2', 'ترجمه 3', 'ترجمه 4']);
    assert.equal(batches.flat().length, 4, 'every cue is delivered via onCues immediately');
  }
  // ب) پاسخ نیمه‌کاره (بدون نشانگر، کپشن آخر ناقص): فقط کپشن‌های بسته اعمال می‌شوند و فقط مفقودها دوباره پرسیده می‌شوند
  {
    const log = setup((n, rows, marker) => {
      if (n === 1) return [fmt(1, 'ترجمه 1'), fmt(2, 'ترجمه 2'), fmt(3, 'ترجمه 3'), fmt(4, 'ترجم')].join('\n\n'); // قطع‌شده
      return rows.map((r) => fmt(r.id, 'ترجمه ' + r.id)).join('\n\n') + '\n' + marker;
    });
    const batches = [];
    const res = await ai.aiTranslateSubtitleDocument(mkDoc(['a', 'b', 'c', 'd', 'e', 'f']), opts({ onCues: (x) => batches.push(x.map((i) => i.id)) }));
    assert.deepEqual(batches[0], [1, 2, 3], 'the possibly truncated 4th cue is never committed from the first response');
    assert.equal(log.length, 2);
    assert.deepEqual(log[1].ids, [4, 5, 6], 'repair request contains only the missing cues');
    assert.equal(res.complete, true);
    assert.equal(res.translations[3], 'ترجمه 4');
  }
  // پ) نشانه‌ی محافظ‌شده حذف شده: دور ترمیم، سپس پذیرش ملایم؛ هیچ‌چیز بلوک را نمی‌اندازد
  {
    const log = setup((_n, rows, marker) => rows.map((r) => fmt(r.id, r.id === 2 ? 'بدون نشانه' : 'ترجمه ' + r.id)).join('\n\n') + '\n' + marker);
    const res = await ai.aiTranslateSubtitleDocument(mkDoc(['x', 'Use MIT and API now', 'z']), opts());
    assert.equal(res.complete, true, 'a damaged cue falls back to readable text instead of failing the block');
    assert.ok(res.translations[1] && res.translations[1].trim());
    assert.ok(log.length <= 3);
  }
  // ت) نیم‌پاسخ سنگین: بلوک از دست نمی‌رود
  {
    setup(() => 'I cannot do this.');
    await assert.rejects(() => ai.aiTranslateSubtitleDocument(mkDoc(['a', 'b']), opts()), /SRT|خوانا/);
  }

  /* ---------- 4) تشخیص پایان پاسخ در آداپتر ---------- */
  const adapter = fs.readFileSync(path.join(__dirname, '..', 'web-ai-adapter.js'), 'utf8');
  assert.match(adapter, /async function waitForResponse\(baseline, requestId, timeoutMs, hints\)/);
  assert.match(adapter, /hasCompletionMarker\(latest, hints\.completionMarker\)/, 'fast path on the end marker');
  assert.match(adapter, /payload\.completionMarker/, 'hints are forwarded from the request payload');
  assert.match(adapter, /throw new Error\(latest\s*\? 'پاسخ هوش مصنوعی تا پایان قابل‌تأیید نشد/, 'a partial answer is still never returned on timeout');
  const bg = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
  assert.match(bg, /completionMarker: String\(message\.completionMarker/, 'background forwards completion hints');
  console.log('lenient-extraction: all assertions passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
