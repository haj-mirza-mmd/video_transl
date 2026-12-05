// v1.17 — جریانی‌شدن دریافت ترجمه، کانال ماندگار job، ضربان قلب و نجات پاسخ ناقص.
const assert = require('node:assert/strict');
global.YTS_RTL = new Set(['fa', 'ar', 'ur']);
const ai = require('../ai.js');

/* ---------- ساخت یک بلوک ۴۰کپشنی مثل اسکرین‌شات ---------- */
const rows = [];
for (let i = 1; i <= 40; i++) {
  rows.push({ id: i, index: i - 1, startMs: (i - 1) * 2500, endMs: i * 2500 - 100, text: `Source line ${i}`, protectedItems: [] });
}
const ts = (ms) => { const h = String(Math.floor(ms / 3600000)).padStart(2, '0'), m = String(Math.floor(ms / 60000) % 60).padStart(2, '0'), s = String(Math.floor(ms / 1000) % 60).padStart(2, '0'), x = String(ms % 1000).padStart(3, '0'); return `${h}:${m}:${s},${x}`; };
const marker = ai.aiSubtitleCompletionMarker(rows, 'TRANSLATION');
assert.match(marker, /^YTSUB_TRANSLATION_COMPLETE_1_40_40_[0-9a-f]{8}$/);
const fullBody = rows.map((r) => `${r.id}\n${ts(r.startMs)} --> ${ts(r.endMs)}\nترجمه‌ی خط ${r.id}`).join('\n\n');
const fullText = fullBody + '\n\n' + marker;

/* ---------- 1) استخراج جریانی: فقط کپشن‌های «بسته‌شده» ---------- */
{
  let prev = 0;
  for (let len = 20; len <= fullText.length; len += 37) {
    const prefix = fullText.slice(0, len);
    let ex;
    try { ex = ai.aiExtractTranslatedCues(prefix, rows, marker, 'fa', { streaming: true }); } catch (_) { continue; }
    assert.ok(ex.accepted.length >= prev, 'تعداد کپشن‌های اعمال‌شده هرگز کم نمی‌شود');
    prev = ex.accepted.length;
    for (const a of ex.accepted) assert.ok(/^ترجمه‌ی خط \d+$/.test(a.text) && a.text.endsWith(String(a.row.id)), 'کپشن نیمه‌تمام هرگز پذیرفته نمی‌شود: ' + a.text);
  }
  const done = ai.aiExtractTranslatedCues(fullText, rows, marker, 'fa', { streaming: true });
  assert.equal(done.accepted.length, 40, 'با دیدن نشانگر همه ۴۰ کپشن بسته است');
  assert.equal(done.markerSeen, true);
  // قبل از نشانگر، کپشن آخر (۴۰) در حالت جریانی هنوز باز است
  const noMarker = ai.aiExtractTranslatedCues(fullBody, rows, marker, 'fa', { streaming: true });
  assert.equal(noMarker.accepted.length, 39, 'آخرین کپشنِ بدون نشانگر در جریان هنوز بسته نیست');
  assert.equal(noMarker.missing.length, 1);
  // در حالت نهایی (غیرجریانی) آخرین شناسه‌ی مورد انتظار پذیرفته می‌شود
  const finalMode = ai.aiExtractTranslatedCues(fullBody, rows, marker, 'fa', {});
  assert.equal(finalMode.accepted.length, 40);
}

/* ---------- ابزار شبیه‌ساز chrome (storage + runtime) ---------- */
function makeChrome() {
  const store = {};
  const listeners = [];
  const chromeMock = {
    storage: {
      local: {
        get: async (k) => (typeof k === 'string' ? (k in store ? { [k]: store[k] } : {}) : {}),
        set: async (obj) => { const changes = {}; for (const [k, v] of Object.entries(obj)) { changes[k] = { oldValue: store[k], newValue: v }; store[k] = v; } listeners.forEach((l) => l(changes, 'local')); },
        remove: async (k) => { delete store[k]; },
      },
      onChanged: { addListener: (l) => listeners.push(l), removeListener: (l) => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); } },
    },
    runtime: { sendMessage: async () => ({ ok: true }) },
  };
  return { chromeMock, store, listeners };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 2) مسیر کامل: ack سریع ← متن جزئی زنده ← نتیجه‌ی نهایی ---------- */
(async () => {
  {
    const { chromeMock, store, listeners } = makeChrome();
    let jobKey = null;
    chromeMock.runtime.sendMessage = async (msg) => {
      if (msg.type === 'webAIDispatch') {
        jobKey = 'ytsub_job:' + msg.requestId;
        // «آداپتور» داخل تب: پس از ack مرحله‌ها و متن جزئی را می‌نویسد
        (async () => {
          const base = { requestId: msg.requestId, state: 'running', submitted: false, heartbeatAt: Date.now() };
          await chromeMock.storage.local.set({ [jobKey]: Object.assign({}, base, { stage: 'typing' }) });
          await wait(20);
          await chromeMock.storage.local.set({ [jobKey]: Object.assign({}, base, { stage: 'waiting', submitted: true, partial: fullBody.slice(0, 900), heartbeatAt: Date.now() }) });
          await wait(20);
          await chromeMock.storage.local.set({ [jobKey]: Object.assign({}, base, { stage: 'waiting', submitted: true, partial: fullBody.slice(0, 2500), heartbeatAt: Date.now() }) });
          await wait(20);
          await chromeMock.storage.local.set({ [jobKey]: Object.assign({}, base, { state: 'done', stage: 'done', submitted: true, text: fullText, partial: fullText, completionVerified: true, heartbeatAt: Date.now() }) });
        })();
        return { ok: true, accepted: true };
      }
      return { ok: true };
    };
    global.chrome = chromeMock;
    const partials = [], stages = [];
    const text = await ai.aiWebChat('chatgpt', 'sys', 'user', { onPartial: (t) => partials.push(t.length), onStage: (s) => stages.push(s), completionMarker: marker });
    assert.equal(text, fullText.trim(), 'متن نهایی کامل برگردانده می‌شود');
    assert.ok(partials.length >= 2, 'متن جزئی پیش از پایان به onPartial می‌رسد (اعمال زنده)');
    assert.ok(stages.includes('typing') && stages.includes('done'));
    assert.equal(store[jobKey], undefined, 'رکورد job پس از مصرف پاک می‌شود');
    assert.equal(listeners.length, 0, 'شنونده‌ی storage آزاد می‌شود');
  }

  /* ---------- 3) ضربان قلب قطع شد ← خطای قطعی با متن جزئی (بی‌انتظار بی‌پایان) ---------- */
  {
    const { chromeMock } = makeChrome();
    const realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
    chromeMock.runtime.sendMessage = async (msg) => {
      if (msg.type === 'webAIDispatch') {
        await chromeMock.storage.local.set({ ['ytsub_job:' + msg.requestId]: { state: 'running', stage: 'waiting', submitted: true, partial: fullBody.slice(0, 700), heartbeatAt: Date.now() } });
        setTimeout(() => { skew += 60000; }, 50); // تب قفل شد: ضربان دیگر نمی‌آید
        return { ok: true };
      }
      return { ok: true };
    };
    global.chrome = chromeMock;
    let err = null;
    try { await ai.aiWebChat('chatgpt', 's', 'u', { completionMarker: marker }); } catch (e) { err = e; }
    Date.now = realNow;
    assert.ok(err, 'قطع ضربان باید خطا بدهد، نه معطل بماند');
    assert.equal(err.fatal, true, 'با متن جزئی، aiCall کل درخواست را دوباره نمی‌فرستد');
    assert.ok(err.partialText && err.partialText.length >= 100, 'متن جزئی برای نجات کپشن‌های کامل همراه خطاست');
  }

  /* ---------- 4) آداپتور هرگز رکورد نساخت ← خطای غیرقطعی (تلاش مجدد امن) ---------- */
  {
    const { chromeMock } = makeChrome();
    const realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
    chromeMock.runtime.sendMessage = async (msg) => { if (msg.type === 'webAIDispatch') { setTimeout(() => { skew += 60000; }, 50); } return { ok: true }; };
    global.chrome = chromeMock;
    let err = null;
    try { await ai.aiWebChat('chatgpt', 's', 'u', {}); } catch (e) { err = e; }
    Date.now = realNow;
    assert.ok(err && /نپذیرفت/.test(err.message), 'نپذیرفتن درخواست توسط تب → خطای روشن');
    assert.notEqual(err.fatal, true, 'چون چیزی ارسال نشده، تلاش مجدد مجاز است');
  }

  /* ---------- 5) خطای job بدون متن جزئی؛ لغو؛ و job ناقص (بدون تأیید پایان) ---------- */
  {
    const { chromeMock } = makeChrome();
    chromeMock.runtime.sendMessage = async (msg) => {
      if (msg.type === 'webAIDispatch') { chromeMock.storage.local.set({ ['ytsub_job:' + msg.requestId]: { state: 'done', stage: 'done', text: 'abc', completionVerified: false, heartbeatAt: Date.now() } }); }
      return { ok: true };
    };
    global.chrome = chromeMock;
    await assert.rejects(() => ai.aiWebChat('chatgpt', 's', 'u', {}), /تأیید نشد/, 'پاسخ بدون تأیید پایان هرگز پذیرفته نمی‌شود');
  }
  {
    const { chromeMock } = makeChrome();
    chromeMock.runtime.sendMessage = async (msg) => {
      if (msg.type === 'webAIDispatch') { chromeMock.storage.local.set({ ['ytsub_job:' + msg.requestId]: { state: 'error', stage: 'error', error: 'درخواست لغو شد.', heartbeatAt: Date.now() } }); }
      return { ok: true };
    };
    global.chrome = chromeMock;
    await assert.rejects(() => ai.aiWebChat('chatgpt', 's', 'u', {}), (e) => e.name === 'AbortError');
  }
  console.log('streaming-harvest: all assertions passed');
})().catch((e) => { console.error(e); process.exit(1); });
