const assert = require('node:assert/strict');
global.YTS_RTL = new Set(['fa', 'ar', 'ur']);
const ai = require('../ai.js');

const original = 'The running time is O(n log n), and the proof uses a graph.';
const guarded = ai.aiProtectSubtitleCue(original, 7, 'graph = گراف');
const row = {
  id: 7,
  startMs: 1250,
  endMs: 2900,
  text: original,
  protectedText: guarded.text,
  protectedItems: guarded.protectedItems,
};
const start = '00:00:01,250';
const end = '00:00:02,900';
let responseBody = guarded.text
  .replace(/^The running time is /, 'زمان اجرا ')
  .replace(', and the proof uses a ', ' است و برهان از یک ')
  .replace(/\.$/, ' استفاده می‌کند.');
const raw = `7\n${start} --> ${end}\n${responseBody}`;
const out = ai.aiValidateTranslatedSrt(raw, [row], 'fa');
assert.equal(out.length, 1);
assert.match(out[0], /O\(n log n\)/, 'math formula is restored unchanged');
assert.match(out[0], /گراف/, 'glossary term is restored');

assert.throws(() => ai.aiValidateTranslatedSrt(`8\n${start} --> ${end}\nمتن`, [row], 'fa'), /شناسه یا تایم‌کد/);
assert.throws(() => ai.aiValidateTranslatedSrt(`7\n00:00:01,500 --> ${end}\nمتن`, [row], 'fa'), /شناسه یا تایم‌کد/);
assert.throws(() => ai.aiValidateTranslatedSrt(`7\n${start} --> ${end}\nمتن`, [row, { ...row, id: 8, startMs: 3000, endMs: 4000 }], 'fa'), /تعداد بلوک/);

const twoRows = [
  { ...row, id: 7 },
  { id: 8, startMs: 3000, endMs: 4000, text: 'Second sentence', protectedItems: [] },
];
const reordered = `8\n00:00:03,000 --> 00:00:04,000\nجمله دوم\n\n7\n${start} --> ${end}\n${responseBody}`;
assert.throws(() => ai.aiValidateTranslatedSrt(reordered, twoRows, 'fa'), /شناسه یا تایم‌کد/);

assert.throws(() => ai.aiAssertCompleteFinishReason('MAX_TOKENS', 'Gemini'), (error) => {
  assert.equal(error.code, 'INVALID_SUBTITLE_DOCUMENT');
  assert.equal(error.incomplete, true);
  assert.equal(error.fatal, true, 'same oversized request must not be retried before adaptive split');
  return true;
}, 'provider token truncation is treated as incomplete document and can be split');
assert.throws(() => ai.aiAssertCompleteFinishReason('length', 'OpenAI'), /سقف توکن/);
assert.throws(() => ai.aiAssertCompleteFinishReason('SAFETY', 'Gemini'), (error) => error.fatal === true);
assert.doesNotThrow(() => ai.aiAssertCompleteFinishReason('STOP', 'OpenAI'));
assert.doesNotThrow(() => ai.aiAssertCompleteFinishReason(undefined, 'Custom provider')); 
const marker = ai.aiSubtitleCompletionMarker([row], 'TRANSLATION');
assert.notEqual(marker, ai.aiSubtitleCompletionMarker([{ ...row, text: 'different source' }], 'TRANSLATION'), 'completion marker is bound to source document content');
const completeWithFence = `\`\`\`srt\n${raw}\n${marker}\n\`\`\``;
assert.equal(ai.aiRequireSubtitleCompletionMarker(completeWithFence, marker), `\`\`\`srt\n${raw}`.trim(), 'completion sentinel is removed while preserving SRT payload');
assert.throws(() => ai.aiRequireSubtitleCompletionMarker(raw, marker), /نشانگر پایان سند/);
assert.throws(() => ai.aiRequireSubtitleCompletionMarker(raw + '\nYTSUB_TRANSLATION_COMPLETE_WRONG', marker), /نشانگر پایان سند/);
assert.throws(() => ai.aiRequireSubtitleCompletionMarker(raw + marker, marker), /نشانگر پایان سند/, 'marker must be on its own final line');
assert.throws(() => ai.aiRequireSubtitleCompletionMarker(raw + '\n' + marker + '\n' + marker, marker), /نشانگر پایان سند/, 'marker must appear exactly once');



(async () => {
  const originalFetch = global.fetch;
  const originalChrome = global.chrome;
  let calls = 0;
  global.chrome = {
    storage: {
      local: {
        get: async (key) => key === 'ai_cfg' ? { ai_cfg: { provider: 'gemini', gemini: { key: 'test-key', model: 'gemini-flash-latest' } } } : {},
      },
    },
  };
  global.fetch = async (_url, options) => {
    calls++;
    const request = JSON.parse(options.body);
    const userPrompt = request.contents[0].parts[0].text;
    if (calls === 1) {
      // Simulate a real provider output-token truncation on the whole 10-cue file.
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '' }] } }] }),
      };
    }
    const sourceMatch = userPrompt.match(/BEGIN_SOURCE_SRT\n([\s\S]*?)\nEND_SOURCE_SRT/);
    const markerMatch = userPrompt.match(/append this exact final line and nothing after it: (YTSUB_[A-Z_]+_\d+_\d+_\d+_[a-f0-9]+)/i);
    assert.ok(sourceMatch, 'source SRT segment is present in each adaptive retry');
    assert.ok(markerMatch, 'document completion marker is required in each adaptive retry');
    const sourceRows = ai.aiParseSrtResponse(sourceMatch[1]);
    const srt = sourceRows.map((item) => `${item.id}\n${item.startTime} --> ${item.endTime}\n${item.text}`).join('\n\n');
    const complete = `${srt}\n${markerMatch[1]}`;
    return {
      ok: true,
      status: 200,
      json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: complete }] } }] }),
    };
  };

  try {
    const cues = Array.from({ length: 10 }, (_, index) => ({
      id: index + 1,
      startMs: index * 2000,
      endMs: index * 2000 + 1500,
      text: index === 0 ? 'The proof uses a graph and O(n log n).' : `Lecture content ${index + 1}.`,
    }));
    const translated = await ai.aiTranslateSubtitleDocument({ cues, sourceLanguage: 'en' }, {
      sourceLang: 'en', targetLang: 'fa', quality: 'balanced',
      profile: { domain: 'mathematics', glossary: 'graph = گراف' },
    });
    assert.equal(calls, 3, 'one truncated request is retried as two contiguous document parts');
    assert.equal(translated.translations.length, 10);
    assert.equal(translated.partCount, 2);
    assert.equal(translated.mode, 'document-parts');
    assert.ok(translated.translations.every((text) => typeof text === 'string' && text.trim()));
  } finally {
    if (originalFetch === undefined) delete global.fetch; else global.fetch = originalFetch;
    if (originalChrome === undefined) delete global.chrome; else global.chrome = originalChrome;
  }
  console.log('ai-document-validation: all assertions passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

