// موتور هوش مصنوعی افزونه؛ فقط یک بار در هر isolated world ثبت می‌شود.
(() => {
  if (globalThis.__YTS_AI_LIB__) return;
// موتور هوش مصنوعی: ارائه‌دهنده‌های رایگان + خط لوله خلاصه‌سازی و تولید سوال بر پایه زیرنویس.
// اصل طراحی: مدل فقط از متن زیرنویس استفاده می‌کند و هر سوال باید "شاهد" (evidence) داشته باشد که
// به‌صورت برنامه‌نویسی در زیرنویس پیدا و تایید می‌شود؛ سوال بدون شاهد معتبر حذف می‌شود.
'use strict';

const AI_DEFAULT_CFG = {
  provider: 'gemini',
  gemini: { key: '', model: 'gemini-flash-latest' },
  groq: { key: '', model: 'llama-3.3-70b-versatile' },
  openrouter: { key: '', model: 'openrouter/free' },
  custom: { base: 'http://localhost:11434/v1', key: '', model: '' },
  nano: {},
};

// chunk = حداکثر کاراکتر هر بخش زیرنویس، gap = فاصله بین درخواست‌ها (میلی‌ثانیه) برای احترام به سقف رایگان
const AI_PROVIDERS = {
  nano: { name: 'Gemini Nano (مدل محلی Chrome؛ پشتیبانی زبان محدود)', chunk: 3800, gap: 0 },
  gemini: { name: 'Google Gemini (کلید رایگان AI Studio)', chunk: 30000, gap: 2500 },
  groq: { name: 'Groq (رایگان و بسیار سریع)', chunk: 9000, gap: 1800 },
  openrouter: { name: 'OpenRouter (مدل‌های رایگان :free)', chunk: 12000, gap: 3500 },
  custom: { name: 'سرور سازگار با OpenAI (Ollama / LM Studio / ...)', chunk: 10000, gap: 0 },
  chatgpt: { name: 'ChatGPT (حساب وبی شخصی)', chunk: 12000, gap: 1800, web: true },
  deepseek: { name: 'DeepSeek Chat (حساب وبی شخصی)', chunk: 12000, gap: 2200, web: true },
  geminiWeb: { name: 'Gemini Web (حساب گوگل شخصی)', chunk: 16000, gap: 1800, web: true },
  claude: { name: 'Claude (حساب وبی شخصی)', chunk: 14000, gap: 2200, web: true },
  perplexity: { name: 'Perplexity (حساب وبی شخصی)', chunk: 10000, gap: 2500, web: true },
};

// سرویس‌های وب در تب اختصاصی همان پروفایل Chrome اجرا می‌شوند؛ افزونه رمز/کوکی را نمی‌خواند.
const AI_WEB_SITES = {
  chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com/', origin: 'https://chatgpt.com', permissionOrigins: ['https://chatgpt.com/*', 'https://chat.openai.com/*', 'https://www.chatgpt.com/*'] },
  deepseek: { name: 'DeepSeek', url: 'https://chat.deepseek.com/', origin: 'https://chat.deepseek.com', permissionOrigins: ['https://chat.deepseek.com/*'] },
  geminiWeb: { name: 'Gemini', url: 'https://gemini.google.com/app', origin: 'https://gemini.google.com', permissionOrigins: ['https://gemini.google.com/*'] },
  claude: { name: 'Claude', url: 'https://claude.ai/new', origin: 'https://claude.ai', permissionOrigins: ['https://claude.ai/*', 'https://www.claude.ai/*'] },
  perplexity: { name: 'Perplexity', url: 'https://www.perplexity.ai/', origin: 'https://www.perplexity.ai', permissionOrigins: ['https://www.perplexity.ai/*', 'https://perplexity.ai/*'] },
};

class AIError extends Error {}

const aiSleep = (ms, signal) =>
  new Promise((res, rej) => {
    if (signal && signal.aborted) return rej(new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });

async function aiLoadCfg() {
  const o = await chrome.storage.local.get('ai_cfg');
  const c = JSON.parse(JSON.stringify(AI_DEFAULT_CFG));
  const s = o.ai_cfg || {};
  for (const k of Object.keys(s)) {
    if (s[k] && typeof s[k] === 'object' && c[k]) Object.assign(c[k], s[k]);
    else c[k] = s[k];
  }
  return c;
}
const aiSaveCfg = (cfg) => chrome.storage.local.set({ ai_cfg: cfg });

// A provider-aware plan: larger, structured batches reduce round trips without
// exceeding the practical output/context limits of slower web and local models.
function aiSubtitleTranslationPlan(cfg) {
  const provider = (cfg && cfg.provider) || 'gemini';
  // Maximum SRT document payload per request. This is deliberately conservative
  // because translated Persian output can be larger in tokens than the source.
  const plans = {
    nano:       { maxDocumentChars: 5200,  maxOutputTokens: 4096, label: 'Gemini Nano' },
    gemini:     { maxDocumentChars: 22000, maxOutputTokens: 16384, label: 'Gemini API' },
    groq:       { maxDocumentChars: 12500, maxOutputTokens: 8192, label: 'Groq' },
    openrouter: { maxDocumentChars: 15000, maxOutputTokens: 8192, label: 'OpenRouter' },
    custom:     { maxDocumentChars: 11000, maxOutputTokens: 4096, label: 'Ollama / LM Studio / OpenAI-compatible' },
    chatgpt:    { maxDocumentChars: 26000, maxOutputTokens: 0, label: 'ChatGPT Web' },
    deepseek:   { maxDocumentChars: 19000, maxOutputTokens: 0, label: 'DeepSeek Web' },
    geminiWeb:  { maxDocumentChars: 22000, maxOutputTokens: 0, label: 'Gemini Web' },
    claude:     { maxDocumentChars: 26000, maxOutputTokens: 0, label: 'Claude Web' },
    perplexity: { maxDocumentChars: 15000, maxOutputTokens: 0, label: 'Perplexity Web' },
  };
  const p = plans[provider] || { maxDocumentChars: 12000, maxOutputTokens: 6144, label: 'Conservative' };
  return { provider, ...p, concurrency: 1, mode: 'whole-document' };
}

function aiLangName(code) {
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(String(code).split('-')[0]); } catch (e) { return 'English'; }
}

/* ------------------------------ تماس با مدل‌ها ------------------------------ */
function aiHttpError(r, body) {
  const e = new AIError(`HTTP ${r.status}: ${String(body).slice(0, 300)}`);
  e.status = r.status;
  e.fatal = [400, 401, 402, 403, 404, 413].includes(r.status);
  const ra = parseFloat(r.headers.get('retry-after'));
  if (ra) e.retryAfter = ra;
  return e;
}

// Provider finish reasons are a stronger completeness signal than parsing the
// visible text alone. A syntactically plausible final SRT cue can still be cut
// off by the provider's output-token ceiling.
function aiAssertCompleteFinishReason(reason, provider) {
  const value = String(reason || '').trim().toUpperCase();
  if (!value || ['STOP', 'END_TURN', 'COMPLETED', 'STOP_SEQUENCE', 'TOOL_CALLS'].includes(value)) return;
  if (['MAX_TOKENS', 'LENGTH', 'MAX_OUTPUT_TOKENS', 'MAX_OUTPUT_LENGTH'].includes(value)) {
    const error = new AIError(`${provider || 'مدل'} خروجی را به‌علت سقف توکن قطع کرد؛ سند باید به بخش‌های کوچک‌تر تقسیم شود.`);
    error.code = 'INVALID_SUBTITLE_DOCUMENT';
    error.incomplete = true;
    error.fatal = true; // Stop retrying the same oversized prompt; let the document splitter adapt.
    throw error;
  }
  if (['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'CONTENT_FILTER'].includes(value)) {
    const error = new AIError(`ارائه‌دهنده پاسخ را با وضعیت ${value} مسدود کرد؛ خروجی ناقص پذیرفته نشد.`);
    error.fatal = true;
    throw error;
  }
}

async function aiGemini(cfg, system, user, opt) {
  const c = cfg.gemini;
  if (!c.key) { const e = new AIError('کلید Gemini وارد نشده است.'); e.fatal = true; throw e; }
  const model = c.model.replace(/^models\//, '');
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', signal: opt.signal,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': c.key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: Object.assign({ temperature: opt.temperature ?? 0.3, maxOutputTokens: opt.maxOutputTokens || 8192 }, opt.json ? { responseMimeType: 'application/json' } : {}),
    }),
  });
  if (!r.ok) throw aiHttpError(r, await r.text().catch(() => ''));
  const d = await r.json();
  const candidate = d.candidates && d.candidates[0];
  if (d.promptFeedback && d.promptFeedback.blockReason) {
    const error = new AIError('درخواست توسط Gemini مسدود شد: ' + d.promptFeedback.blockReason);
    error.fatal = true;
    throw error;
  }
  aiAssertCompleteFinishReason(candidate && candidate.finishReason, 'Gemini');
  const text = ((candidate && candidate.content && candidate.content.parts) || []).map((p) => p.text || '').join('');
  if (!text) throw new AIError('پاسخ خالی از Gemini' + (candidate && candidate.finishReason ? ' (' + candidate.finishReason + ')' : ''));
  return text;
}

async function aiOpenAI(base, key, model, system, user, opt, jsonMode, extraHeaders) {
  if (!model) { const e = new AIError('نام مدل وارد نشده است.'); e.fatal = true; throw e; }
  const send = async (withJson) => {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, extraHeaders || {});
    if (key) headers.Authorization = 'Bearer ' + key;
    const body = { model, temperature: opt.temperature ?? 0.3, max_tokens: opt.maxOutputTokens || 6144, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
    if (withJson) body.response_format = { type: 'json_object' };
    return fetch(base.replace(/\/+$/, '') + '/chat/completions', { method: 'POST', signal: opt.signal, headers, body: JSON.stringify(body) });
  };
  let r = await send(opt.json && jsonMode);
  if (r.status === 400 && opt.json && jsonMode) r = await send(false); // برخی مدل‌ها json_object را پشتیبانی نمی‌کنند
  if (!r.ok) throw aiHttpError(r, await r.text().catch(() => ''));
  const d = await r.json();
  const choice = d.choices && d.choices[0];
  aiAssertCompleteFinishReason(choice && choice.finish_reason, model || 'مدل سازگار با OpenAI');
  const text = choice && choice.message && choice.message.content;
  if (!text) throw new AIError('پاسخ خالی از مدل');
  return text;
}

const AI_NANO_SUPPORTED_LANGS = new Set(['de', 'en', 'es', 'fr', 'ja']);
function aiNanoOptions(lang, outputLang) {
  const inputCode = String(lang || 'en').split('-')[0].toLowerCase();
  const outputCode = String(outputLang || lang || 'en').split('-')[0].toLowerCase();
  const unsupported = [inputCode, outputCode].filter((code) => !AI_NANO_SUPPORTED_LANGS.has(code));
  if (unsupported.length) return { supported: false, inputCode, outputCode, unsupported: [...new Set(unsupported)] };
  return {
    supported: true,
    inputCode,
    outputCode,
    options: {
      expectedInputs: [{ type: 'text', languages: [...new Set([inputCode])] }],
      expectedOutputs: [{ type: 'text', languages: [outputCode] }],
    },
  };
}

// این تابع وضعیت واقعی مدل را از خود Chrome می‌گیرد؛ وجود API به معنی دانلود/آماده‌بودن مدل نیست.
async function aiNanoAvailability(lang, outputLang) {
  if (typeof LanguageModel === 'undefined' || typeof LanguageModel.availability !== 'function') {
    return { state: 'unsupported', label: 'Prompt API در این پروفایل Chrome در دسترس نیست.' };
  }
  try {
    const languageCheck = aiNanoOptions(lang, outputLang || lang);
    if (!languageCheck.supported) {
      return { state: 'unsupported_language', label: `Gemini Nano زبان انتخابی (${aiTranslationLanguage(lang)} به ${aiTranslationLanguage(outputLang || lang)}) را پشتیبانی نمی‌کند. زبان‌های پشتیبانی‌شده: آلمانی، انگلیسی، اسپانیایی، فرانسوی و ژاپنی. از ارائه‌دهنده دیگری استفاده کنید.` };
    }
    const options = languageCheck.options;
    const state = await LanguageModel.availability(options);
    const labels = {
      available: `Gemini Nano برای ترجمه ${aiTranslationLanguage(lang)} به ${aiTranslationLanguage(outputLang || lang)} آماده است.`,
      downloadable: 'Gemini Nano برای این جفت‌زبان قابل دریافت است؛ هنوز دانلود/نصب نشده.',
      downloading: 'دریافت مدل Gemini Nano توسط Chrome در حال انجام است.',
      unavailable: `Gemini Nano برای جفت‌زبان ${aiTranslationLanguage(lang)} به ${aiTranslationLanguage(outputLang || lang)} در این دستگاه/نسخه در دسترس نیست.`,
    };
    return { state, label: labels[state] || `وضعیت اعلام‌شده از Chrome: ${state}` };
  } catch (error) {
    if (error && error.name === 'NotSupportedError') {
      return { state: 'unavailable', label: `Gemini Nano برای جفت‌زبان ${aiTranslationLanguage(lang)} به ${aiTranslationLanguage(outputLang || lang)} پشتیبانی نمی‌شود.` };
    }
    return { state: 'error', label: `بررسی Gemini Nano ناموفق بود: ${error.message}` };
  }
}

async function aiNano(system, user, opt) {
  if (typeof LanguageModel === 'undefined') {
    const e = new AIError('Prompt API در این پروفایل Chrome در دسترس نیست.');
    e.fatal = true; throw e;
  }
  const languageCheck = aiNanoOptions(opt.sourceLang || opt.lang, opt.targetLang || opt.lang);
  if (!languageCheck.supported) {
    const e = new AIError('Gemini Nano این جفت‌زبان را پشتیبانی نمی‌کند. زبان‌های موجود در Prompt API فعلی Chrome: آلمانی، انگلیسی، اسپانیایی، فرانسوی و ژاپنی. برای فارسی یا چینی از Gemini API، ChatGPT، DeepSeek یا مدل محلی استفاده کنید.');
    e.fatal = true; throw e;
  }
  const lm = languageCheck.options;
  let av;
  try { av = await LanguageModel.availability(lm); }
  catch (error) {
    if (error && error.name === 'NotSupportedError') {
      const e = new AIError('Gemini Nano جفت‌زبان انتخاب‌شده را پشتیبانی نمی‌کند.'); e.fatal = true; throw e;
    }
    throw error;
  }
  if (av === 'unavailable') {
    const e = new AIError('Gemini Nano برای زبان/سخت‌افزار فعلی در دسترس نیست.');
    e.fatal = true; throw e;
  }
  const session = await LanguageModel.create(Object.assign({}, lm, {
    initialPrompts: [{ role: 'system', content: system }],
    signal: opt.signal,
    monitor(m) {
      m.addEventListener('downloadprogress', (e) => {
        if (opt.onDownload) opt.onDownload({ loaded: e.loaded, total: e.total });
      });
    },
  }));
  try { return await session.prompt(user, { signal: opt.signal }); } finally { try { session.destroy(); } catch (e) {} }
}

/* ===== v1.17: دریافت قطعی پاسخ وب‌اِی‌آی =====
   پیش‌تر کل پاسخ از یک پیام طولانیِ Service Worker عبور می‌کرد؛ اگر آن کانال می‌مُرد (مثلاً SW خاموش می‌شد)،
   افزونه بی‌پایان منتظر می‌ماند. اکنون:
   1) درخواست فقط «تحویل» داده می‌شود (ack فوری).
   2) آداپتور داخل تب ChatGPT وضعیت/متن جزئی/نتیجه نهایی را در chrome.storage.local می‌نویسد (job:<id>).
   3) این تابع با storage.onChanged + پولینگ پشتیبان، متن جزئی را به onPartial می‌دهد (اعمال زنده‌ی کپشن‌ها)
      و نتیجه نهایی را برمی‌دارد. ضربان قلب (heartbeat) و ددلاین‌ها تضمین می‌کنند هیچ انتظاری بی‌پایان نیست. */
const AI_JOB_PREFIX = 'ytsub_job:';
const AI_JOB_ACCEPT_MS = 20000;      // آداپتور باید ظرف این مدت رکورد کار را بسازد
const AI_JOB_HEARTBEAT_MS = 25000;   // نبودن ضربان تب = تب قفل/بسته شده
const AI_JOB_MAX_MS = 25 * 60000;    // سقف مطلق (صف + تولید)

async function aiWebChat(provider, system, user, opt) {
  const requestId = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  if (opt.signal && opt.signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const key = AI_JOB_PREFIX + requestId;

  let ack;
  try {
    ack = await chrome.runtime.sendMessage({
      type: 'webAIDispatch', provider, requestId, system, user,
      timeoutMs: 600000,
      completionMarker: opt.completionMarker || '', firstId: opt.firstId || 0, lastId: opt.lastId || 0,
    });
  } catch (error) {
    // هنوز چیزی ارسال نشده؛ تلاش مجدد امن است.
    throw new AIError('ارتباط با پس‌زمینه‌ی افزونه برقرار نشد: ' + (error && error.message || error));
  }
  if (!ack || !ack.ok) {
    const e = new AIError((ack && ack.error) || 'اتصال به تب هوش مصنوعی برقرار نشد.');
    e.fatal = !!(ack && ack.userAction); // فقط وقتی کاربر باید کاری بکند (ورود/مجوز)
    throw e;
  }

  return await new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let settled = false, lastPartial = '', lastStage = '', sawRecord = false, polling = false;
    let timer = null, onChanged = null, onAbort = null;

    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      try { chrome.storage.onChanged.removeListener(onChanged); } catch (_) {}
      if (opt.signal && onAbort) opt.signal.removeEventListener('abort', onAbort);
      try { chrome.storage.local.remove(key).catch(() => {}); } catch (_) {}
      fn(arg);
    };
    const fail = (message, extra) => {
      const e = new AIError(message);
      Object.assign(e, extra || {});
      if (lastPartial && !e.partialText) e.partialText = lastPartial;
      // با متن جزئی: aiCall نباید کل درخواست را دوباره بفرستد؛ aiRunTranslationRequest کپشن‌های کامل را نجات می‌دهد.
      if (e.partialText) e.fatal = true;
      finish(reject, e);
    };
    const handle = (job) => {
      if (!job || settled) return;
      sawRecord = true;
      if (job.stage && job.stage !== lastStage) {
        lastStage = job.stage;
        if (opt.onStage) { try { opt.onStage(job.stage, job); } catch (_) {} }
      }
      if (typeof job.partial === 'string' && job.partial && job.partial !== lastPartial) {
        lastPartial = job.partial;
        if (opt.onPartial) { try { opt.onPartial(job.partial, job); } catch (_) {} }
      }
      if (job.state === 'done') {
        const text = String(job.text || '').trim();
        if (job.completionVerified !== true) return fail('پایان پاسخ در تب هوش مصنوعی تأیید نشد؛ خروجی ناقص پذیرفته نشد.', { fatal: false });
        if (!text) return fail('پاسخ متنی از صفحه هوش مصنوعی دریافت نشد.', { fatal: false });
        if (opt.onPartial && text !== lastPartial) { try { opt.onPartial(text, job); } catch (_) {} }
        return finish(resolve, text);
      }
      if (job.state === 'error') {
        if (/درخواست لغو شد/.test(job.error || '')) return finish(reject, new DOMException('Aborted', 'AbortError'));
        return fail(job.error || 'خطای نامشخص در تب هوش مصنوعی.', { fatal: job.userAction === true, partialText: lastPartial || undefined });
      }
    };
    const poll = async () => {
      if (settled || polling) return;
      polling = true;
      try {
        const rec = (await chrome.storage.local.get(key))[key];
        if (settled) return;
        if (rec) {
          handle(rec);
          if (!settled && rec.state !== 'done' && rec.state !== 'error' && Date.now() - Number(rec.heartbeatAt || 0) > AI_JOB_HEARTBEAT_MS) {
            const submitted = rec.submitted === true;
            fail(`تب هوش مصنوعی بیش از ${Math.round(AI_JOB_HEARTBEAT_MS / 1000)} ثانیه پاسخ نداد (مرحله: ${rec.stage || '؟'}). تب را باز و فعال نگه دارید.`, { fatal: false, submitted });
            try { chrome.runtime.sendMessage({ type: 'webAICancel', provider, requestId }).catch(() => {}); } catch (_) {}
          }
        } else if (!sawRecord && Date.now() - startedAt > AI_JOB_ACCEPT_MS) {
          fail('تب هوش مصنوعی درخواست را نپذیرفت (پل صفحه پاسخ نداد)؛ هیچ پیامی ارسال نشد و دوباره تلاش می‌شود.', { fatal: false });
        }
        if (!settled && Date.now() - startedAt > AI_JOB_MAX_MS) fail('مهلت کل دریافت پاسخ پایان یافت.', { fatal: false });
      } catch (_) { /* خطای گذرای storage؛ دور بعد */ }
      finally { polling = false; }
    };

    onChanged = (changes, area) => { if (area === 'local' && changes[key] && changes[key].newValue) handle(changes[key].newValue); };
    chrome.storage.onChanged.addListener(onChanged);
    timer = setInterval(poll, 600);
    if (opt.signal) {
      onAbort = () => {
        try { chrome.runtime.sendMessage({ type: 'webAICancel', provider, requestId }).catch(() => {}); } catch (_) {}
        finish(reject, new DOMException('Aborted', 'AbortError'));
      };
      opt.signal.addEventListener('abort', onAbort, { once: true });
    }
    poll();
  });
}

async function aiOnce(cfg, system, user, opt) {
  switch (cfg.provider) {
    case 'nano': return aiNano(system, user, opt);
    case 'gemini': return aiGemini(cfg, system, user, opt);
    case 'groq': return aiOpenAI('https://api.groq.com/openai/v1', cfg.groq.key, cfg.groq.model, system, user, opt, true);
    case 'openrouter': return aiOpenAI('https://openrouter.ai/api/v1', cfg.openrouter.key, cfg.openrouter.model, system, user, opt, false);
    case 'custom': return aiOpenAI(cfg.custom.base, cfg.custom.key, cfg.custom.model, system, user, opt, true);
    case 'chatgpt': case 'deepseek': case 'geminiWeb': case 'claude': case 'perplexity':
      return aiWebChat(cfg.provider, system, user, opt);
  }
  throw new AIError('ارائه‌دهنده نامعتبر');
}

// با تلاش مجدد و احترام به محدودیت نرخ (429)
async function aiCall(cfg, system, user, opt) {
  opt = opt || {};
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    try { return await aiOnce(cfg, system, user, opt); } catch (e) {
      last = e;
      if (e.name === 'AbortError' || e.fatal) throw e;
      const wait = e.retryAfter ? e.retryAfter * 1000 + 500 : (e.status === 429 ? 15000 : 2500) * Math.pow(2, attempt);
      if (opt.onWait) opt.onWait(wait, e);
      await aiSleep(Math.min(wait, 70000), opt.signal);
    }
  }
  throw last;
}

function aiParseJSON(txt) {
  let s = String(txt == null ? '' : txt).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(s); } catch (e) {}
  const a = s.search(/[\[{]/);
  if (a < 0) throw new AIError('JSON در پاسخ مدل پیدا نشد');
  const close = s[a] === '{' ? '}' : ']';
  const b = s.lastIndexOf(close);
  let c = s.slice(a, b + 1);
  try { return JSON.parse(c); } catch (e) {}
  c = c.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(c);
}

async function aiJSON(cfg, system, user, opt) {
  opt = Object.assign({}, opt, { json: true });
  const t = await aiCall(cfg, system, user, opt);
  try { return aiParseJSON(t); } catch (e) {
    const t2 = await aiCall(cfg, system, user + '\n\nIMPORTANT: Output ONLY one valid JSON value. No prose, no markdown.', opt);
    return aiParseJSON(t2);
  }
}


/* ------------------------- ترجمه تخصصی و همگام زیرنویس ------------------------- */
function aiTranslationLanguage(code) {
  const names = {
    fa: 'Persian', en: 'English', ar: 'Arabic', tr: 'Turkish', ur: 'Urdu',
    de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', ru: 'Russian',
    'zh-CN': 'Simplified Chinese', ja: 'Japanese', ko: 'Korean', hi: 'Hindi',
    pt: 'Portuguese', nl: 'Dutch', sv: 'Swedish', pl: 'Polish', uk: 'Ukrainian',
  };
  const key = String(code || 'auto');
  return names[key] || names[key.split('-')[0]] || aiLangName(key);
}

function aiValidateSubtitleTranslations(parsed, expectedIds) {
  const rows = parsed && (parsed.translations || parsed.items);
  if (!Array.isArray(rows)) throw new AIError('ساختار پاسخ ترجمه معتبر نیست: آرایه translations دریافت نشد.');
  const expected = new Set(expectedIds.map(Number));
  const seen = new Map();
  for (const row of rows) {
    const id = Number(row && row.id);
    const value = String((row && (row.text ?? row.translation)) ?? '').trim().replace(/\s*\n\s*/g, ' ');
    if (!Number.isInteger(id) || !expected.has(id) || !value || seen.has(id)) {
      throw new AIError('پاسخ ترجمه شناسه‌ی تکراری/نامعتبر یا متن خالی دارد؛ برای جلوگیری از جابه‌جایی زیرنویس رد شد.');
    }
    seen.set(id, value);
  }
  if (seen.size !== expected.size) throw new AIError(`تعداد ترجمه‌ها با زیرنویس‌ها برابر نیست (${seen.size}/${expected.size})؛ پاسخ رد شد.`);
  return expectedIds.map((id) => seen.get(Number(id)));
}

function aiBuildSubtitleTermIndex(cues) {
  const stop = new Set(('the a an and or but if then else of to in on at by for from with without as is are was were be been being it this that these those we you they he she i do does did have has had not no yes can could would should will may might must their our your its into over under about than such also very more most less some any each every both either same different use using used based let make made get gets which what when where who how').split(' '));
  const counts = new Map();
  const add = (term, cueIndex) => {
    term = String(term || '').trim();
    if (!term || term.length < 3 || term.length > 48) return;
    let row = counts.get(term);
    if (!row) counts.set(term, row = { count: 0, cues: new Set() });
    if (!row.cues.has(cueIndex)) { row.cues.add(cueIndex); row.count++; }
  };
  (cues || []).forEach((cue, cueIndex) => {
    const text = String(Array.isArray(cue) ? cue[2] : (typeof cue === 'string' ? cue : cue && cue.text) || '');
    for (const m of text.matchAll(/\b[A-Z][A-Z0-9]{1,}(?:[-_][A-Z0-9]+)*\b/g)) add(m[0], cueIndex);
    const words = (text.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) || []).filter((w) => !stop.has(w));
    for (const word of words) add(word, cueIndex);
    for (const size of [2, 3]) {
      for (let i = 0; i + size <= words.length; i++) {
        const phrase = words.slice(i, i + size).join(' ');
        if (phrase.length <= 48) add(phrase, cueIndex);
      }
    }
  });
  return [...counts.entries()]
    .filter(([term, row]) => row.count >= 2 || /^[A-Z][A-Z0-9]{1,}$/.test(term))
    .sort((a, b) => (b[1].count - a[1].count) || (b[0].length - a[0].length))
    .slice(0, 90)
    .map(([term]) => term)
    .join(' | ');
}

function aiSubtitleProfile(profile, sourceLang, targetLang) {
  const p = profile || {};
  const domains = {
    mathematics: 'Mathematics, formal logic, mathematical proofs and discrete mathematics',
    'computer-science': 'Computer science, algorithms, data structures and theoretical computer science',
    'machine-learning': 'Artificial intelligence, machine learning, neural networks and statistics',
    physics: 'Physics, applied mathematics and physical sciences',
    engineering: 'Engineering, systems and applied sciences',
    'general-academic': 'University-level academic lecture and scholarly terminology',
    general: 'General film, documentary or conversational content',
  };
  const domain = String(p.domain || 'general');
  return {
    content_domain: domains[domain] || domain,
    collection_or_platform: String(p.collection || ''),
    course_or_series: String(p.course || ''),
    course_period_or_edition: String(p.period || ''),
    translation_focus: String(p.focus || ''),
    glossary_source_equals_target: String(p.glossary || '').slice(0, 6000),
    document_level_terminology_index: String(p.termIndex || '').slice(0, 3500),
    source_language: aiTranslationLanguage(sourceLang),
    target_language: aiTranslationLanguage(targetLang),
  };
}

function aiParseLockedGlossary(glossary) {
  const rows = [];
  for (const raw of String(glossary || '').split(/\r?\n/)) {
    const m = raw.match(/^\s*(.{1,100}?)\s*(?:=|=>|→)\s*(.{1,120}?)\s*$/);
    if (m && m[1].trim() && m[2].trim()) rows.push({ source: m[1].trim(), target: m[2].trim() });
  }
  return rows.sort((a, b) => b.source.length - a.source.length);
}

function aiProtectSubtitleCue(text, cueId, glossary) {
  let output = String(text || '');
  const protectedItems = [];
  const add = (value, kind, replacement) => {
    const token = `YTSLOCK_${cueId}_${protectedItems.length + 1}_END`;
    protectedItems.push({ token, value, kind, replacement: replacement || '' });
    return token;
  };
  const protectRegex = (regex, kind) => {
    output = output.replace(regex, (match) => add(match, kind));
  };

  // Preserve exact syntax before translating prose around it.
  protectRegex(/```[\s\S]*?```|`[^`\n]+`/g, 'code');
  protectRegex(/\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$|\$(?!\s)[^$\n]{1,180}\$/g, 'math');
  protectRegex(/https?:\/\/[^\s)\]}>,;]+/gi, 'url');
  protectRegex(/\b(?:O|o|Ω|ω|Θ|θ)\s*\([A-Za-z0-9_+\-*/^().,\s]{1,36}\)/g, 'math');
  protectRegex(/\b[A-Za-z_][A-Za-z0-9_]*(?:\s*(?:=|≠|≤|≥|∈|∉|⊆|⊂|→|↔|\+|−|\*|\/|\^)\s*)[A-Za-z0-9_{}()[\].,+*/<>=−×÷|∑∏∀∃≤≥≠∈∉⊆∪∩→↔:-]+/g, 'math');
  protectRegex(/\b(?!YTSLOCK_)[A-Z]{2,}(?:[-_][A-Z0-9]+)*\b/g, 'identifier');
  protectRegex(/\b(?!YTSLOCK_)[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b/g, 'identifier');

  // Explicit glossary entries are locked to the user's chosen target equivalent.
  for (const entry of aiParseLockedGlossary(glossary)) {
    const escaped = entry.source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let re;
    try { re = new RegExp(`(^|[^\\p{L}\\p{N}_])(${escaped})(?=$|[^\\p{L}\\p{N}_])`, 'giu'); }
    catch (_) { re = new RegExp(`(^|\\W)(${escaped})(?=$|\\W)`, 'gi'); }
    output = output.replace(re, (whole, prefix, term) => prefix + add(term, 'glossary', entry.target));
  }
  protectedItems.sort((a, b) => output.indexOf(a.token) - output.indexOf(b.token));
  return { text: output, protectedItems };
}

function aiRestoreSubtitleMarkers(text, protectedItems, targetLang, cueId) {
  let out = String(text || '');
  const rtl = YTS_RTL.has(String(targetLang || '').split('-')[0]) || String(targetLang || '').split('-')[0] === 'fa';
  const markerList = (protectedItems || []).map((item) => item.token);
  const actualMarkerOrder = (out.match(/YTSLOCK_\d+_\d+_END/g) || []);
  if (actualMarkerOrder.length !== markerList.length || actualMarkerOrder.some((token, i) => token !== markerList[i])) {
    throw new AIError(`ترتیب نشانه‌های ریاضی/اصطلاح در زیرنویس ${cueId} تغییر کرده است؛ پاسخ رد شد.`);
  }
  for (const item of protectedItems || []) {
    const escaped = item.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const count = (out.match(new RegExp(escaped, 'g')) || []).length;
    if (count !== 1) throw new AIError(`نشانه‌ی ریاضی/اصطلاح در زیرنویس ${cueId} حذف یا تکرار شده است؛ برای جلوگیری از خراب‌شدن فرمول، پاسخ رد شد.`);
    let value = item.kind === 'glossary' ? item.replacement : item.value;
    if (rtl && item.kind !== 'glossary') value = '\u2066' + value + '\u2069';
    out = out.replace(item.token, value);
  }
  if (/YTSLOCK_\d+_\d+_END/.test(out)) throw new AIError(`نشانه‌ی محافظت‌نشده در زیرنویس ${cueId} باقی مانده است.`);
  return out.trim();
}


/* ---------------------- ترجمه فایل کامل SRT در سطح سند ---------------------- */
function aiSubtitleSrtTimestamp(ms) {
  ms = Math.max(0, Math.round(Number(ms) || 0));
  const hh = Math.floor(ms / 3600000);
  const mm = Math.floor((ms % 3600000) / 60000);
  const ss = Math.floor((ms % 60000) / 1000);
  const mmm = ms % 1000;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')},${String(mmm).padStart(3, '0')}`;
}

function aiSubtitleTimeToMs(value) {
  const parts = String(value || '').replace(',', '.').split(':').map(Number);
  if (parts.length !== 3 || parts.some((x) => !Number.isFinite(x))) return NaN;
  const seconds = parts[2];
  const whole = Math.floor(seconds);
  const millis = Math.round((seconds - whole) * 1000);
  return parts[0] * 3600000 + parts[1] * 60000 + whole * 1000 + millis;
}

function aiSerializeSubtitleRows(rows, useProtectedText = true) {
  return rows.map((row) => `${row.id}\n${aiSubtitleSrtTimestamp(row.startMs)} --> ${aiSubtitleSrtTimestamp(row.endMs)}\n${useProtectedText ? row.protectedText : row.text}`).join('\n\n');
}

function aiParseSrtResponse(raw) {
  let text = String(raw == null ? '' : raw).replace(/^\uFEFF/, '').trim();
  text = text.replace(/^```(?:srt|text|subtitles)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const pattern = /(?:^|\n)(\d+)\s*\n\s*((?:\d{1,2}:)?\d{2}:\d{2}[,.]\d{3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}[,.]\d{3})[^\n]*\n/g;
  const headers = [];
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const start = match.index + (match[0].startsWith('\n') ? 1 : 0);
    headers.push({ start, bodyStart: pattern.lastIndex, id: Number(match[1]), startTime: match[2], endTime: match[3] });
  }
  if (!headers.length) {
    const error = new AIError('مدل خروجی SRT قابل‌خواندن برنگرداند. فایل کامل اعمال نشد.');
    error.code = 'INVALID_SUBTITLE_DOCUMENT';
    throw error;
  }
  if (text.slice(0, headers[0].start).trim()) {
    const error = new AIError('مدل قبل از فایل SRT توضیح اضافه کرده است؛ خروجی برای جلوگیری از خرابی رد شد.');
    error.code = 'INVALID_SUBTITLE_DOCUMENT';
    throw error;
  }
  return headers.map((header, i) => {
    const bodyEnd = i + 1 < headers.length ? headers[i + 1].start : text.length;
    const body = text.slice(header.bodyStart, bodyEnd).trim();
    return { id: header.id, startTime: header.startTime, endTime: header.endTime, text: body };
  });
}

function aiValidateTranslatedSrt(raw, expectedRows, targetLang) {
  const actual = aiParseSrtResponse(raw);
  if (actual.length !== expectedRows.length) {
    const error = new AIError(`تعداد بلوک‌های SRT با فایل اصلی برابر نیست (${actual.length}/${expectedRows.length}).`);
    error.code = 'INVALID_SUBTITLE_DOCUMENT';
    throw error;
  }
  const out = [];
  for (let i = 0; i < expectedRows.length; i++) {
    const expected = expectedRows[i], row = actual[i];
    const sameStart = aiSubtitleTimeToMs(row.startTime) === expected.startMs;
    const sameEnd = aiSubtitleTimeToMs(row.endTime) === expected.endMs;
    if (row.id !== expected.id || !sameStart || !sameEnd || !row.text) {
      const error = new AIError(`شناسه یا تایم‌کد زیرنویس شماره ${expected.id} تغییر کرده یا جابه‌جا شده است؛ فایل اعمال نشد.`);
      error.code = 'INVALID_SUBTITLE_DOCUMENT';
      throw error;
    }
    // Restore protected formula/code/identifier/glossary markers only after validating
    // their count and order in the exact original cue.
    out.push(aiRestoreSubtitleMarkers(row.text, expected.protectedItems, targetLang, expected.id));
  }
  return out;
}

function aiChooseSubtitlePartEnd(rows, start, maxChars) {
  let end = start, chars = 0;
  while (end < rows.length) {
    const rowSize = String(rows[end].protectedText || rows[end].text || '').length + 48;
    if (end > start && chars + rowSize > maxChars) break;
    chars += rowSize;
    end++;
  }
  if (end >= rows.length) return rows.length;
  const minimum = Math.min(end, start + 8);
  const searchFrom = Math.max(minimum, end - 10);
  for (let i = end - 1; i >= searchFrom; i--) {
    const text = String(rows[i].text || '').trim();
    const sentenceEnd = /[.!?؟。！？:;][\s"'”’)}\]]*$/.test(text);
    const pause = i + 1 < rows.length && rows[i + 1].startMs - rows[i].endMs >= 1000;
    if (sentenceEnd || pause) return i + 1;
  }
  return Math.max(start + 1, end);
}

function aiSplitSubtitleDocumentRows(rows, maxChars) {
  const parts = [];
  let start = 0;
  while (start < rows.length) {
    const end = aiChooseSubtitlePartEnd(rows, start, maxChars);
    parts.push(rows.slice(start, end));
    start = end;
  }
  return parts;
}

function aiSubtitleCompletionMarker(rows, stage = 'TRANSLATION') {
  const first = rows && rows.length ? Number(rows[0].id) : 0;
  const last = rows && rows.length ? Number(rows[rows.length - 1].id) : 0;
  const count = rows ? rows.length : 0;
  let hash = 2166136261;
  for (const row of rows || []) {
    const value = `${row.id}|${row.startMs}|${row.endMs}|${row.text}|`;
    for (let i = 0; i < value.length; i++) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  }
  const digest = (hash >>> 0).toString(16).padStart(8, '0');
  return `YTSUB_${stage}_COMPLETE_${first}_${last}_${count}_${digest}`;
}

function aiRequireSubtitleCompletionMarker(raw, marker) {
  // Permit a closing Markdown fence from a non-compliant chat UI, but require
  // the unique sentinel to be the final content. This catches silent truncation
  // even when the returned last SRT cue happens to remain syntactically valid.
  let text = String(raw == null ? '' : raw).trim().replace(/\s*```[ \t]*$/, '').trim();
  const markerAt = marker ? text.lastIndexOf(marker) : -1;
  const markerPrefix = markerAt >= 0 ? text.slice(0, markerAt) : '';
  const markerIsFinalLine = markerAt >= 0 && /(?:^|\r?\n)\s*$/.test(markerPrefix);
  if (!marker || !text.endsWith(marker) || markerAt !== text.indexOf(marker) || !markerIsFinalLine) {
    const error = new AIError('نشانگر پایان سند در خط پایانی و به‌شکل یکتا دریافت نشد؛ پاسخ ممکن است ناقص یا خراب شده باشد. فایل روی ویدیو اعمال نشد.');
    error.code = 'INVALID_SUBTITLE_DOCUMENT';
    error.incomplete = true;
    throw error;
  }
  text = text.slice(0, -marker.length).trim();
  return text;
}

/* ===== v1.16: استخراج مقاوم و تک‌تک‌کپشن (بدون ردِ کل بلوک) =====
   اصول:
   - شناسه‌ها تنها کلید تطبیق‌اند؛ تایم‌کدی که مدل برمی‌گرداند هرگز استفاده نمی‌شود و
     زمان شروع/پایان همیشه از سند منبع می‌آید (امکان به‌هم‌ریختگی زمانی صفر است).
   - هر کپشن معتبر بلافاصله تحویل می‌شود (onCues)؛ کپشن‌های ناقص/خراب فقط خودشان دوباره پرسیده می‌شوند.
   - کپشن آخرِ پاسخ فقط وقتی «بسته» است که نشانگر پایان دیده شود یا آخرین شناسه‌ی مورد انتظار باشد. */
const AI_DIGITS_FA = '۰۱۲۳۴۵۶۷۸۹';
const AI_DIGITS_AR = '٠١٢٣٤٥٦٧٨٩';
function aiNormalizeDigitsSameLength(s) {
  return String(s).replace(/[۰-۹٠-٩]/g, (d) => { let i = AI_DIGITS_FA.indexOf(d); if (i < 0) i = AI_DIGITS_AR.indexOf(d); return String(i); });
}
function aiMarkerKey(s) { return String(s || '').replace(/[^a-z0-9]/gi, '').toLowerCase(); }
// موقعیت نشانگر پایان را حتی اگر رابط وب آن را با Markdown/فاصله/بک‌اسلش تغییر داده باشد پیدا می‌کند.
function aiLocateMarker(text, marker) {
  const key = aiMarkerKey(marker);
  if (!key) return -1;
  let stripped = '';
  const map = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/[a-z0-9]/i.test(ch)) { stripped += ch.toLowerCase(); map.push(i); }
  }
  const at = stripped.lastIndexOf(key);
  return at < 0 ? -1 : map[at];
}
const AI_UI_JUNK = /^(copy|copy code|copy to clipboard|share|edit|regenerate|retry|like|dislike|good response|bad response|read aloud|srt|text|plaintext)$/i;
function aiStripTrailingUiJunk(body) {
  const lines = String(body).split('\n');
  while (lines.length > 1 && (!lines[lines.length - 1].trim() || AI_UI_JUNK.test(lines[lines.length - 1].trim()))) lines.pop();
  return lines.join('\n').trim();
}
function aiParseSrtLenient(raw, marker) {
  let text = String(raw == null ? '' : raw).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let markerSeen = false;
  const at = aiLocateMarker(text, marker);
  if (at >= 0) { markerSeen = true; text = text.slice(0, at); }
  text = text.replace(/^[ \t]*```[a-z]*[ \t]*$/gim, '');
  const norm = aiNormalizeDigitsSameLength(text); // طول یکسان؛ اندیس‌ها با متن اصلی منطبق می‌مانند
  const time = '((?:\\d{1,2}:)?\\d{1,2}:\\d{2}[,.]\\d{1,3})';
  const re = new RegExp('(?:^|\\n)[ \\t>*#_`-]*(\\d{1,6})[ \\t.:)*_`]*\\n\\s*' + time + '[ \\t]*(?:-->|->|—>|–>|→|=>)[ \\t]*' + time + '[^\\n]*(?:\\n|$)', 'g');
  const headers = [];
  let m;
  while ((m = re.exec(norm)) !== null) {
    headers.push({ start: m.index, bodyStart: re.lastIndex, id: Number(m[1]) });
    if (m[0].length === 0) re.lastIndex++;
  }
  if (!headers.length) {
    const error = new AIError('مدل خروجی SRT قابل‌خواندن برنگرداند.');
    error.code = 'INVALID_SUBTITLE_DOCUMENT';
    throw error;
  }
  const entries = headers.map((h, i) => {
    const end = i + 1 < headers.length ? headers[i + 1].start : text.length;
    return { id: h.id, text: aiStripTrailingUiJunk(text.slice(h.bodyStart, end).trim()) };
  });
  return { entries, markerSeen };
}
// بازگردانی نشانه‌های محافظ؛ ترتیب آزاد است (در فارسی ترتیب جمله طبیعی جابه‌جا می‌شود).
function aiRestoreMarkersTolerant(text, items, targetLang, cueId) {
  const base = String(targetLang || '').split('-')[0];
  const rtl = YTS_RTL.has(base) || base === 'fa';
  let out = String(text || '').replace(/YTSLOCK[\s_*\\`-]*(\d+)[\s_*\\`-]*(\d+)[\s_*\\`-]*END/gi, (_m, a, b) => `YTSLOCK_${a}_${b}_END`);
  let ok = true;
  for (const item of items || []) {
    if (!out.includes(item.token)) { ok = false; continue; }
    let value = item.kind === 'glossary' ? item.replacement : item.value;
    if (rtl && item.kind !== 'glossary') value = '\u2066' + value + '\u2069';
    out = out.split(item.token).join(value);
  }
  if (/YTSLOCK_\d+_\d+_END/.test(out)) { ok = false; out = out.replace(/[ \t]*YTSLOCK_\d+_\d+_END[ \t]*/g, ' '); }
  return { ok, text: out.replace(/[ \t]{2,}/g, ' ').trim() };
}
function aiExtractTranslatedCues(raw, rows, marker, targetLang, opts) {
  opts = opts || {};
  const { entries, markerSeen } = aiParseSrtLenient(raw, marker);
  const lastExpectedId = rows.length ? rows[rows.length - 1].id : null;
  const byId = new Map();
  entries.forEach((e, i) => {
    const isLast = i === entries.length - 1;
    // در حالت جریانی (streaming) آخرین کپشنِ متن نیمه‌تمام است مگر نشانگر پایان دیده شده باشد.
    const closed = !isLast || markerSeen || (!opts.streaming && e.id === lastExpectedId);
    if (!byId.has(e.id) || (!byId.get(e.id).text && e.text)) byId.set(e.id, { text: e.text, closed });
  });
  const accepted = [], bad = [], missing = [];
  for (const row of rows) {
    const e = byId.get(row.id);
    if (!e || !e.text || !e.closed) { missing.push(row); continue; }
    const r = aiRestoreMarkersTolerant(e.text, row.protectedItems, targetLang, row.id);
    if (!r.ok && opts.strictMarkers !== false) { bad.push({ row, text: r.text }); continue; }
    if (!r.text) { missing.push(row); continue; }
    accepted.push({ row, text: r.text });
  }
  return { accepted, bad, missing, markerSeen, parsed: entries.length };
}

function aiBuildTranslationRequest(rows, context, repair) {
  const { sourceLang, targetLang, profile, partIndex, partCount } = context;
  const sourceSrt = aiSerializeSubtitleRows(rows, true);
  const completionMarker = aiSubtitleCompletionMarker(rows, repair ? 'REPAIR' : 'TRANSLATION');
  const rtlTarget = YTS_RTL.has(String(targetLang).split('-')[0]) || String(targetLang).split('-')[0] === 'fa';
  const system = [
    'You are a senior professional subtitle translator. You receive one SRT document (or a contiguous part, or a list of selected cues) from a lecture/video.',
    `Translate every cue from ${aiTranslationLanguage(sourceLang)} into ${aiTranslationLanguage(targetLang)}.`,
    'READ THE ENTIRE PROVIDED SRT AS A COHERENT DOCUMENT before translating. Use meaning from earlier and later captions to resolve incomplete clauses, references, definitions, and terminology.',
    'FILE INTEGRITY: Keep every cue number exactly as given, in the same order, with its timestamp line. Do not merge, split, add, delete, renumber or reorder cues. Every cue number must appear exactly once.',
    'Translate only caption text. Do not translate cue numbers, timestamps, speaker identifiers, code, URLs, formulae, variables, theorem names, abbreviations, or protected YTSLOCK markers.',
    'Copy every YTSLOCK marker exactly once inside the same cue. You may move a marker inside the sentence to keep the target language natural, but never alter its characters.',
    'Maintain document-wide terminology consistency. Follow the course profile and glossary. Prefer established terminology over literal word-for-word renderings.',
    'Translate concepts and logical relationships, not source word order. Preserve quantifiers, negation, implication, conditionals, comparison, causality, definitions, and scope.',
    rtlTarget ? 'TARGET IS PERSIAN / RIGHT-TO-LEFT. Use fluent, idiomatic Persian sentence order. Keep Latin identifiers, equations, code, and formulas unchanged.' : 'Use fluent natural target-language syntax and retain embedded Latin identifiers and formulas unchanged.',
    'Keep subtitle wording concise enough for on-screen display, but do not summarize, omit information, add explanations, or invent content.',
    'OUTPUT ONLY the translated SRT cues (plain text, no markdown fences, no introduction, no conclusion).',
  ].join('\n');
  const user = [
    'TRANSLATION PROFILE (apply consistently):',
    JSON.stringify(profile, null, 2),
    repair
      ? 'These are selected cues that must be translated again (cue numbers may be non-consecutive). Keep each original cue number.'
      : `DOCUMENT PART: ${partIndex} of ${partCount}. This is a contiguous file segment; keep all supplied cue numbers.`,
    `EXPECTED CUE COUNT: ${rows.length}.`,
    'BEGIN_SOURCE_SRT',
    sourceSrt,
    'END_SOURCE_SRT',
    'Return every source cue exactly once, translated.',
    `After the final cue, append this exact final line and nothing after it: ${completionMarker}`,
  ].join('\n\n');
  return { system, user, completionMarker };
}

async function aiRunTranslationRequest(cfg, rows, context, options, mode, onStream) {
  const req = aiBuildTranslationRequest(rows, context, !!mode.repair);
  const strictMarkers = !mode.lenient;
  const opt = {
    json: false, temperature: 0.08,
    maxOutputTokens: context.plan.maxOutputTokens || undefined,
    sourceLang: context.sourceLang, targetLang: context.targetLang, lang: context.targetLang,
    signal: options.signal,
    completionMarker: req.completionMarker,
    firstId: rows[0].id, lastId: rows[rows.length - 1].id,
    onWait: (waitMs, error) => {
      if (options.onProgress) options.onProgress({ phase: 'rate-limit-wait', waitMs, message: String(error && error.message || error || '') });
    },
    onStage: (stage, info) => { if (options.onProgress) options.onProgress({ phase: 'web-stage', stage, info }); },
    // v1.17: هر کپشنِ «بسته‌شده» همان لحظه‌ای که ChatGPT/… آن را می‌نویسد روی ویدیو اعمال می‌شود.
    onPartial: onStream ? (text) => {
      try {
        const ex = aiExtractTranslatedCues(text, rows, req.completionMarker, context.targetLang, { strictMarkers, streaming: true });
        if (ex.accepted.length) onStream(ex.accepted);
      } catch (_) { /* متن نیمه‌تمام هنوز قابل‌خواندن نیست */ }
    } : undefined,
  };
  let raw;
  try {
    raw = await aiCall(cfg, req.system, req.user, opt);
  } catch (error) {
    // پاسخ وسط راه قطع شد: کپشن‌های کامل‌شده حفظ می‌شوند و فقط باقی‌مانده دوباره پرسیده می‌شود.
    if (error && error.partialText && error.name !== 'AbortError') {
      try {
        const salvaged = aiExtractTranslatedCues(error.partialText, rows, req.completionMarker, context.targetLang, { strictMarkers, streaming: true });
        if (salvaged.accepted.length) return salvaged;
      } catch (_) {}
      error.fatal = false;
    }
    throw error;
  }
  return aiExtractTranslatedCues(raw, rows, req.completionMarker, context.targetLang, { strictMarkers });
}

async function aiTranslateSubtitleSrtPart(cfg, rows, context, options) {
  const results = new Map(); // row.index → متن نهایی
  const commit = (list) => {
    const fresh = list.filter((it) => !results.has(it.row.index));
    if (!fresh.length) return;
    fresh.forEach((it) => results.set(it.row.index, it.text));
    if (options.onCues) options.onCues(fresh.map((it) => ({ index: it.row.index, id: it.row.id, text: it.text })));
  };
  const first = await aiRunTranslationRequest(cfg, rows, context, options, { repair: false, lenient: false }, commit);
  commit(first.accepted);
  const damaged = new Map(first.bad.map((b) => [b.row.index, b.text]));
  let pending = [...first.missing, ...first.bad.map((b) => b.row)].sort((a, b) => a.index - b.index);

  // فقط کپشن‌های مفقود/خراب دوباره پرسیده می‌شوند (حداکثر دو دور)، نه کل بلوک.
  for (let round = 1; round <= 2 && pending.length; round++) {
    if (options.signal && options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (options.onProgress) options.onProgress({ phase: 'repair', round, pendingCount: pending.length });
    let ex = null;
    try { ex = await aiRunTranslationRequest(cfg, pending, context, options, { repair: true, lenient: round === 2 }, commit); }
    catch (error) {
      if (error && (error.name === 'AbortError' || error.fatal)) throw error;
      continue;
    }
    commit(ex.accepted);
    ex.bad.forEach((b) => damaged.set(b.row.index, b.text));
    pending = pending.filter((r) => !results.has(r.index));
  }
  // آخرین راه: متن خوانا با نشانه‌های ازدست‌رفته، بهتر از کپشن خالی است.
  commit(pending.filter((r) => damaged.get(r.index)).map((r) => ({ row: r, text: damaged.get(r.index) })));
  pending = pending.filter((r) => !results.has(r.index));

  let reviewed = false;
  if (options.quality === 'deep' && !pending.length) {
    try { reviewed = await aiReviewTranslatedPart(cfg, rows, results, context, options); } catch (error) { if (error && error.name === 'AbortError') throw error; }
  }
  return { translations: rows.map((r) => (results.has(r.index) ? results.get(r.index) : null)), reviewed, missing: pending };
}

// بازبینی مستقل (حالت «بسیار دقیق»): اصلاحیه‌ی هر کپشن فقط در صورت سالم‌ماندن فرمول/کد/اصطلاح اعمال می‌شود.
async function aiReviewTranslatedPart(cfg, rows, results, context, options) {
  const { sourceLang, targetLang, profile, plan } = context;
  const rtlTarget = YTS_RTL.has(String(targetLang).split('-')[0]) || String(targetLang).split('-')[0] === 'fa';
  const fmt = (row, body) => `${row.id}\n${aiSubtitleSrtTimestamp(row.startMs)} --> ${aiSubtitleSrtTimestamp(row.endMs)}\n${body}`;
  const reviewSystem = [
    'You are an independent bilingual technical subtitle proofreader.',
    `Review SRT translations from ${aiTranslationLanguage(sourceLang)} into ${aiTranslationLanguage(targetLang)}.`,
    'Correct only genuine semantic omissions/additions, technical terminology errors, grammar mistakes, or logic changes. Do not stylistically rewrite correct translations.',
    'Keep cue numbers and order. Preserve mathematical expressions, code, variable names, URLs and identifiers exactly. Honor the supplied course profile and glossary.',
    rtlTarget ? 'Use idiomatic Persian RTL sentence order; keep formulas and Latin identifiers unchanged.' : 'Use natural target-language grammar.',
    'Return the complete corrected SRT only. No explanation, JSON, or markdown fence.',
  ].join('\n');
  const reviewMarker = aiSubtitleCompletionMarker(rows, 'REVIEW');
  const reviewUser = [
    'COURSE PROFILE:', JSON.stringify(profile),
    'SOURCE SRT:', rows.map((r) => fmt(r, r.text)).join('\n\n'),
    'DRAFT TRANSLATION SRT:', rows.map((r) => fmt(r, results.get(r.index))).join('\n\n'),
    'Return the reviewed complete SRT only.',
    `After the final SRT cue, append this exact final line and nothing after it: ${reviewMarker}`,
  ].join('\n\n');
  const raw = await aiCall(cfg, reviewSystem, reviewUser, {
    json: false, temperature: 0.08, maxOutputTokens: plan.maxOutputTokens || undefined,
    sourceLang, targetLang, lang: targetLang, signal: options.signal,
    completionMarker: reviewMarker, firstId: rows[0].id, lastId: rows[rows.length - 1].id,
  });
  const { entries } = aiParseSrtLenient(raw, reviewMarker);
  const byId = new Map(entries.map((e) => [e.id, e.text]));
  const changes = [];
  for (const row of rows) {
    const candidate = byId.get(row.id);
    if (!candidate) continue;
    const cleanText = String(candidate).replace(/[\u2066-\u2069]/g, '');
    const a = aiProtectSubtitleCue(row.text, row.id, '').protectedItems;
    const b = aiProtectSubtitleCue(cleanText, row.id, '').protectedItems;
    if (a.length !== b.length || a.some((x) => !b.some((y) => y.kind === x.kind && y.value === x.value))) continue;
    if (cleanText !== String(results.get(row.index)).replace(/[\u2066-\u2069]/g, '')) {
      const guarded = aiProtectSubtitleCue(cleanText, row.id, '');
      let restored = guarded.text;
      const rtl = rtlTarget;
      for (const item of guarded.protectedItems) restored = restored.split(item.token).join(rtl ? '\u2066' + item.value + '\u2069' : item.value);
      results.set(row.index, restored.trim());
      changes.push({ index: row.index, id: row.id, text: restored.trim() });
    }
  }
  if (changes.length && options.onCues) options.onCues(changes);
  return true;
}

async function aiTranslateSubtitleDocument(document, options) {
  options = options || {};
  if (!document || !Array.isArray(document.cues) || !document.cues.length) throw new AIError('سند کامل زیرنویس برای ترجمه موجود نیست.');
  const cfg = await aiLoadCfg();
  const plan = aiSubtitleTranslationPlan(cfg);
  const sourceLang = options.sourceLang || document.sourceLanguage || 'auto';
  const targetLang = options.targetLang || 'fa';
  const rawProfile = Object.assign({}, options.profile || {});
  rawProfile.termIndex = rawProfile.termIndex || document.termIndex || aiBuildSubtitleTermIndex(document.cues);
  const profile = aiSubtitleProfile(rawProfile, sourceLang, targetLang);

  const rows = document.cues.map((cue, index) => {
    const id = Number(cue.id == null ? index + 1 : cue.id);
    const startMs = Number(cue.startMs != null ? cue.startMs : Math.round(Number(cue.start || 0) * 1000));
    const endMs = Number(cue.endMs != null ? cue.endMs : Math.round(Number(cue.end || 0) * 1000));
    const text = String(cue.text || '').trim();
    if (!Number.isInteger(id) || !text || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new AIError(`اطلاعات زیرنویس شماره ${index + 1} معتبر نیست.`);
    const guarded = aiProtectSubtitleCue(text, id, rawProfile.glossary || '');
    return { index, id, startMs, endMs, text, protectedText: guarded.text, protectedItems: guarded.protectedItems };
  });
  if (new Set(rows.map((x) => x.id)).size !== rows.length) throw new AIError('شناسه‌های سند زیرنویس یکتا نیستند.');

  const parts = aiSplitSubtitleDocumentRows(rows, plan.maxDocumentChars);
  const output = new Array(rows.length).fill(null);
  const partTotal = parts.length;
  let completedPartCount = 0, adaptivePartitioned = false, reviewedAll = true;
  if (options.onProgress) options.onProgress({ phase: 'prepared', part: 0, total: partTotal, cueCount: rows.length, mode: partTotal === 1 ? 'single-file' : 'document-parts' });

  const runPart = (partRows, partIndex) => aiTranslateSubtitleSrtPart(cfg, partRows, { sourceLang, targetLang, profile, plan, partIndex, partCount: partTotal }, options);
  const store = (partRows, result) => {
    partRows.forEach((row, i) => { if (typeof result.translations[i] === 'string' && result.translations[i].trim()) output[row.index] = result.translations[i]; });
    reviewedAll = reviewedAll && !!result.reviewed;
  };

  for (let partIndex = 0; partIndex < parts.length; partIndex++) {
    if (options.signal && options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const partRows = parts[partIndex];
    if (options.onProgress) options.onProgress({ phase: 'sending', part: partIndex + 1, total: partTotal, cueCount: rows.length, partCueCount: partRows.length, mode: partTotal === 1 ? 'single-file' : 'document-parts' });
    try {
      store(partRows, await runPart(partRows, partIndex + 1));
      completedPartCount++;
    } catch (error) {
      // فقط وقتی هیچ کپشنی قابل‌خواندن نبود یا سقف توکن رد شد، همان بخش به دو زیرسند پیوسته تقسیم می‌شود.
      const providerLimitError = error && (error.status === 413 || /(?:context window|too many tokens|token limit|max(?:imum)?[_ -]?(?:output[_ -]?)?tokens|prompt.{0,20}too long|input.{0,20}too long|response.{0,20}truncat)/i.test(String(error.message || '')));
      if (error && (error.code === 'INVALID_SUBTITLE_DOCUMENT' || providerLimitError) && partRows.length >= 10) {
        const midpoint = Math.floor(partRows.length / 2);
        for (const [subIndex, subRows] of [partRows.slice(0, midpoint), partRows.slice(midpoint)].entries()) {
          if (options.onProgress) options.onProgress({ phase: 'retry-partition', part: partIndex + 1, total: partTotal, subPart: subIndex + 1, cueCount: rows.length, partCueCount: subRows.length, mode: 'document-parts' });
          store(subRows, await runPart(subRows, `${partIndex + 1}.${subIndex + 1}`));
          completedPartCount++;
        }
        adaptivePartitioned = true;
      } else throw error;
    }
    if (options.onProgress) options.onProgress({ phase: 'part-complete', part: partIndex + 1, total: partTotal, cueCount: rows.length, partCueCount: partRows.length, mode: partTotal === 1 ? 'single-file' : 'document-parts' });
  }

  const missingIds = rows.filter((r) => output[r.index] == null).map((r) => r.id);
  return {
    translations: output,
    missingIds,
    complete: missingIds.length === 0,
    cueCount: rows.length,
    partCount: completedPartCount,
    mode: partTotal === 1 && !adaptivePartitioned ? 'single-file' : 'document-parts',
    reviewed: options.quality === 'deep' && reviewedAll,
    selfChecked: true,
    provider: cfg.provider,
    model: AI_WEB_SITES[cfg.provider] ? `${AI_WEB_SITES[cfg.provider].name} (نشست وب)` : ((cfg[cfg.provider] || {}).model || cfg.provider),
  };
}

async function aiTranslateSubtitleBatch(cues, options) {
  options = options || {};
  if (!Array.isArray(cues) || !cues.length) return { translations: [], reviewed: false };
  if (cues.length > 32) throw new AIError('برای حفظ دقت، هر دسته حداکثر ۳۲ قطعه زیرنویس می‌پذیرد.');

  const cfg = await aiLoadCfg();
  const sourceLang = options.sourceLang || 'auto';
  const targetLang = options.targetLang || 'fa';
  const profile = aiSubtitleProfile(options.profile, sourceLang, targetLang);
  const rows = cues.map((cue, i) => {
    const id = Number(cue.id == null ? i + 1 : cue.id);
    const guarded = aiProtectSubtitleCue(String(cue.text || '').trim(), id, options.profile && options.profile.glossary);
    return {
      id,
      start_seconds: Number.isFinite(+cue.start) ? +cue.start : null,
      end_seconds: Number.isFinite(+cue.end) ? +cue.end : null,
      previous_caption_context: String(cue.before || '').slice(0, 220),
      protected_source_text: guarded.text,
      protected_markers: guarded.protectedItems.map((x) => ({ marker: x.token, kind: x.kind, fixed_target: x.kind === 'glossary' ? x.replacement : undefined })),
      protectedItems: guarded.protectedItems,
      source_text: String(cue.text || '').trim(),
      next_caption_context: String(cue.after || '').slice(0, 220),
    };
  });
  if (rows.some((x) => !x.source_text)) throw new AIError('زیرنویس خالی در بسته‌ی ترجمه وجود دارد.');
  if (new Set(rows.map((x) => x.id)).size !== rows.length) throw new AIError('شناسه‌ی زیرنویس‌ها یکتا نیست.');

  const sourceName = aiTranslationLanguage(sourceLang);
  const targetName = aiTranslationLanguage(targetLang);
  const rtlTarget = YTS_RTL.has(String(targetLang).split('-')[0]) || String(targetLang).split('-')[0] === 'fa';
  const system = [
    'You are an expert audiovisual subtitle translator for university-level mathematics and computer science.',
    `Translate from ${sourceName} to ${targetName}.`,
    'The input is a chronological, complete-document slice. Each row is one subtitle cue with immutable identity and timing.',
    'CRITICAL ID AND TIMING RULES:',
    '1. Return exactly one translation for every input id, exactly once. Never merge, split, omit, duplicate, reorder ids, or invent cues.',
    '2. Translate protected_source_text only. previous_caption_context and next_caption_context are context only, not text to translate.',
    '3. Preserve the intended connection between adjacent fragments, but keep each fragment attached to its original id. Do not move words or clauses between ids.',
    '4. Never return or alter timestamps. The application owns and preserves the source cue millisecond times; never generate timestamps.',
    '5. Every YTSLOCK marker is immutable. Copy each marker exactly once and in its original local order. Never translate, delete, duplicate, reformat, or move a marker to another cue.',
    '6. For protected glossary markers, preserve the marker; the application restores the exact user-approved target equivalent.',
    '7. Preserve all formulas, equations, code, variable names, URLs, acronyms, API names, theorem names, and identifiers exactly via their markers.',
    '8. Apply the supplied academic domain, course, period, focus, user glossary, and document-level terminology index consistently across all batches. Reuse one natural target-language equivalent for repeated terms. The index is context, not extra text to translate.',
    '9. Translate meaning, not English word order. Use natural target-language syntax while preserving logical scope, quantifiers, negation, conditions, implications, comparisons, and cause/effect relations.',
    rtlTarget ? '10. TARGET SCRIPT IS RIGHT-TO-LEFT: write natural Persian/RTL grammar. Keep embedded Latin identifiers and formulas in their normal left-to-right order; do not reverse English token order. Do not insert manual line breaks.' : '10. Use natural target-language grammar and retain embedded Latin identifiers in normal left-to-right order.',
    '11. Keep cue text concise for on-screen reading, but do not omit information, summarize, explain, or add commentary.',
    '12. Before returning, silently self-check every cue against its source for omissions, additions, terminology consistency, and marker integrity. Do this within this single response; do not output the audit.',
    'OUTPUT CONTRACT: Return ONLY JSON: {"translations":[{"id":1,"text":"..."}]}. Include every id exactly once and no other fields.',
  ].join('\n');
  const promptRows = rows.map((r) => ({
    id: r.id,
    start_seconds: r.start_seconds,
    end_seconds: r.end_seconds,
    previous_caption_context: r.previous_caption_context,
    text_to_translate: r.protected_source_text,
    next_caption_context: r.next_caption_context,
    locked_markers: r.protected_markers,
  }));
  const user = JSON.stringify({
    translation_profile: profile,
    batch_contract: { chronological: true, cue_count: rows.length, preserve_one_to_one_mapping: true },
    subtitle_cues: promptRows,
  });
  const opt = {
    json: true,
    temperature: 0.08,
    maxOutputTokens: Math.min(8192, Math.max(4096, rows.reduce((n, r) => n + r.source_text.length * 2, 0))),
    sourceLang, targetLang, lang: targetLang,
    signal: options.signal,
    onWait: options.onWait,
  };
  const ids = rows.map((x) => x.id);
  const firstRaw = await aiJSON(cfg, system, user, opt);
  let firstPass;
  try {
    firstPass = aiValidateSubtitleTranslations(firstRaw, ids);
  } catch (validationError) {
    const repairInput = user + '\n\nThe previous response violated the exact id/marker contract. Return corrected JSON with all ids exactly once and every marker preserved exactly once in its original cue. Validation issue: ' + String(validationError.message || validationError) + '\nPrevious response: ' + JSON.stringify(firstRaw);
    const repairedRaw = await aiJSON(cfg, system, repairInput, opt);
    firstPass = aiValidateSubtitleTranslations(repairedRaw, ids);
  }
  const restoredFirstPass = firstPass.map((text, i) => aiRestoreSubtitleMarkers(text, rows[i].protectedItems, targetLang, rows[i].id));

  // Optional second independent review is intentionally a premium/slower mode.
  let finalTranslations = restoredFirstPass;
  let reviewed = false;
  let reviewWarning = '';
  if (options.quality === 'deep') {
    try {
      const reviewSystem = [
        'You are an independent senior bilingual subtitle reviewer for technical university lectures.',
        `Review translations from ${sourceName} to ${targetName}.`,
        'Correct only genuine semantic omissions/additions, incorrect logic, grammar problems, or inconsistent terminology.',
        'Do not change cue ids, merge/split cues, modify formulas, code, identifiers, acronyms, or timing. Preserve every YTSLOCK marker exactly once and in order. Preserve target-language sentence structure and concise subtitle style.',
        'Do not rewrite correct text just for stylistic preference. Return one string per id in JSON only: {"translations":[{"id":1,"text":"..."}]}.',
      ].join('\n');
      const reviewInput = JSON.stringify({
        translation_profile: profile,
        items: rows.map((r, i) => ({ id: r.id, source_text: r.source_text, draft_translation: firstPass[i], locked_markers: r.protected_markers })),
      });
      const reviewedRaw = await aiJSON(cfg, reviewSystem, reviewInput, opt);
      const reviewedMarkers = aiValidateSubtitleTranslations(reviewedRaw, ids);
      finalTranslations = reviewedMarkers.map((text, i) => aiRestoreSubtitleMarkers(text, rows[i].protectedItems, targetLang, rows[i].id));
      reviewed = true;
    } catch (error) {
      if (error && error.name === 'AbortError') throw error;
      reviewWarning = 'بازبینی دوم کامل نشد؛ ترجمه‌ی دسته‌ایِ خودبازبینی‌شده حفظ شد: ' + String(error && error.message || error).slice(0, 180);
    }
  }

  const provider = cfg.provider;
  const model = AI_WEB_SITES[provider] ? `${AI_WEB_SITES[provider].name} (نشست وب)` : ((cfg[provider] || {}).model || provider);
  return { translations: finalTranslations, reviewed, reviewWarning, provider, model, batchCount: 1, cueCount: rows.length };
}

/* ------------------------------ ابزار زیرنویس ------------------------------ */
// cues: [[start,end,text],...]
function aiChunks(cues, maxChars) {
  const chunks = [];
  let cur = null;
  for (let i = 0; i < cues.length; i++) {
    const line = `[${Math.round(cues[i][0])}] ${cues[i][2]}`;
    if (cur && cur.len + line.length > maxChars) { chunks.push(cur); cur = null; }
    if (!cur) cur = { a: i, b: i, lines: [], len: 0 };
    cur.lines.push(line); cur.len += line.length + 1; cur.b = i + 1;
  }
  if (cur) chunks.push(cur);
  if (chunks.length > 1 && chunks[chunks.length - 1].len < maxChars * 0.25) { // ادغام تکه کوچک آخر
    const l = chunks.pop(), p = chunks[chunks.length - 1];
    p.lines = p.lines.concat(l.lines); p.len += l.len; p.b = l.b;
  }
  return chunks;
}

const aiNorm = (s) => String(s == null ? '' : s).toLowerCase().replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function aiTokens(cues, a, b) {
  const toks = [], cue = [];
  for (let i = a; i < b; i++) for (const t of aiNorm(cues[i][2]).split(' ')) if (t) { toks.push(t); cue.push(i); }
  return { toks, cue };
}

function aiLcs(a, b) {
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = [0];
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[b.length];
}

// پیدا کردن شاهد در زیرنویس؛ خروجی: {i (اندیس توکن), score} یا null
function aiLocate(evidence, T) {
  const e = aiNorm(evidence).split(' ').filter(Boolean);
  const n = e.length;
  if (n < 3) return null;
  const toks = T.toks;
  for (let i = 0; i + n <= toks.length; i++) {
    let ok = true;
    for (let j = 0; j < n; j++) if (toks[i + j] !== e[j]) { ok = false; break; }
    if (ok) return { i, score: 1 };
  }
  let best = null;
  for (let i = 0; i < toks.length; i++) {
    if (toks[i] !== e[0] && toks[i] !== e[1] && toks[i] !== e[2]) continue;
    const sc = aiLcs(e, toks.slice(i, i + n + 4)) / n;
    if (!best || sc > best.score) best = { i, score: sc };
  }
  return best && best.score >= 0.85 ? best : null;
}

/* ------------------------------ پرامپت‌ها ------------------------------ */
const AI_SYS =
  'You are a careful study assistant. You ONLY use information explicitly stated in the provided video transcript. ' +
  'Never add outside knowledge, never guess. The transcript may contain speech-recognition errors; do not "fix" facts. ' +
  'Output ONLY valid JSON (no markdown, no commentary).';

const aiMapPrompt = (text, L) =>
  `TRANSCRIPT SEGMENT (each line is "[seconds] text"):\n<<<\n${text}\n>>>\n\n` +
  `Task: extract the main points of this segment. Write in ${L}.\n` +
  `Return JSON: {"topic":"<=8 words","points":[{"t":<the number in brackets of the line where it is said>,"text":"one clear sentence"}],` +
  `"keywords":[{"word":"a single word exactly as spoken that is B1 level or harder and useful for a language learner"}]}\n` +
  `Rules: 3-8 points; 0-6 keywords; every keyword must appear verbatim in the segment; only state what the segment says.`;

const aiCompressPrompt = (notes, L) =>
  `NOTES from consecutive parts of the video:\n<<<\n${notes}\n>>>\n\nMerge them into one shorter note in ${L}. ` +
  `Return JSON: {"topic":"<=8 words","points":[{"t":<seconds from the notes>,"text":"sentence"}]} with at most 8 points. Keep only what the notes say.`;

const aiReducePrompt = (notes, L, style, dur) =>
  `NOTES (chronological) from a video of about ${Math.round(dur / 60)} minutes:\n<<<\n${notes}\n>>>\n\n` +
  `Write the final study summary in ${L}, using ONLY the notes. ` +
  (style === 'detailed'
    ? 'tldr: 5-7 sentences. outline: one item per major topic (6-20 items). takeaways: 8-12 items.'
    : 'tldr: 2-3 sentences. outline: 4-10 items. takeaways: 4-6 items.') +
  `\nReturn JSON: {"tldr":"...","outline":[{"t":<seconds from the notes>,"title":"short title","summary":"1-2 sentences"}],"takeaways":["..."]}`;

const AI_DIFF = {
  easy: 'EASY: tests a fact stated directly and explicitly; the answer words appear in the transcript almost verbatim.',
  medium: 'MEDIUM: tests understanding; the speaker paraphrases or the learner must combine two nearby statements.',
  hard: 'HARD: tests inference, cause/effect, comparison, or the speaker\'s reasoning, but is still fully supported by the transcript; distractors must be plausible and drawn from the video\'s topic.',
};

function aiQuizPrompt(text, L, n, diff, types, level) {
  const d = diff === 'mixed'
    ? `Mix of difficulties (about a third each).\n${AI_DIFF.easy}\n${AI_DIFF.medium}\n${AI_DIFF.hard}`
    : AI_DIFF[diff];
  return `TRANSCRIPT SEGMENT (each line is "[seconds] text"):\n<<<\n${text}\n>>>\n\n` +
    `Create ${n} quiz question(s) in ${L} from this segment.\nDifficulty: ${d}\nAllowed types: ${types.join(', ')}.\n` +
    `Learner level: CEFR ${level}. Keep the QUESTION and OPTION wording at that level; the evidence must stay exact.\n` +
    `Return JSON: {"questions":[{"type":"mcq|tf|cloze|short","difficulty":"easy|medium|hard","q":"...","options":["","","",""],` +
    `"answer":<mcq: index 0-3 | tf: true/false | cloze: the missing word(s) | short: a model answer>,` +
    `"evidence":"8-30 consecutive words COPIED EXACTLY from the segment that prove the answer","explanation":"one sentence"}]}\n` +
    `Rules:\n- Every question must be answerable ONLY from this segment; evidence must be copied word for word (ignore case/punctuation).\n` +
    `- mcq: exactly 4 options, exactly 1 correct; the 3 wrong options must NOT be stated as true in the segment.\n` +
    `- tf: make about half of them false by changing one fact; the explanation must state the true fact.\n` +
    `- cloze: q is ONE sentence from the transcript with the key word replaced by ____ ; the evidence must contain that sentence.\n` +
    `- short: ask for a short factual answer (1-12 words).\n- Do not ask about sponsors, ads, greetings, or the speaker's name.`;
}

const aiVerifyPrompt = (items) =>
  'For each question below, answer it using ONLY its evidence text. If the evidence does not clearly determine the answer, use null.\n' +
  items.map((x, k) =>
    `#${k} TYPE:${x.type}\nQ: ${x.q}\n` + (x.type === 'mcq' ? x.options.map((o, j) => `  ${j}) ${o}`).join('\n') + '\n' : '') + `EVIDENCE: ${x.evidence}`).join('\n\n') +
  '\n\nReturn JSON: {"answers":[{"i":<question number>,"a":<mcq: option index | tf: true/false | cloze: the missing word | null>}]}';

/* ------------------------------ خلاصه‌سازی ------------------------------ */
// o: {cues, lang, cfg, style, onProgress(msg,frac), signal}
async function aiSummarize(o) {
  const P = AI_PROVIDERS[o.cfg.provider], L = aiLangName(o.lang);
  const chunks = aiChunks(o.cues, P.chunk);
  const dur = o.cues.length ? o.cues[o.cues.length - 1][1] : 0;
  const base = { signal: o.signal, lang: o.lang, onWait: (ms) => o.onProgress(`محدودیت نرخ ارائه‌دهنده؛ ${Math.round(ms / 1000)} ثانیه صبر…`), onDownload: (p) => o.onProgress(`دانلود مدل: ${Math.round((p && typeof p === 'object' ? p.loaded : p) * 100)}٪`) };
  let notes = [];
  const kw = new Map(), warns = [];
  const steps = chunks.length + 2;
  for (let k = 0; k < chunks.length; k++) {
    o.onProgress(`استخراج نکات بخش ${k + 1} از ${chunks.length}`, k / steps);
    try {
      const r = await aiJSON(o.cfg, AI_SYS, aiMapPrompt(chunks[k].lines.join('\n'), L), base);
      const pts = (r.points || []).filter((p) => p && p.text).map((p) => ({ t: Number.isFinite(+p.t) ? Math.round(+p.t) : Math.round(o.cues[chunks[k].a][0]), text: String(p.text) }));
      if (pts.length) notes.push({ topic: String(r.topic || ''), points: pts });
      const T = aiTokens(o.cues, chunks[k].a, chunks[k].b);
      for (const w of r.keywords || []) {
        const word = String((w && w.word) || w || '').trim();
        const nw = aiNorm(word);
        if (!nw || nw.includes(' ') || nw.length < 4 || kw.has(nw)) continue;
        const idx = T.toks.indexOf(nw);
        if (idx < 0) continue;
        const ci = T.cue[idx];
        kw.set(nw, { word: word.toLowerCase(), t: Math.round(o.cues[ci][0]), ci });
      }
    } catch (e) {
      if (e.name === 'AbortError' || e.fatal) throw e;
      warns.push(`بخش ${k + 1} خلاصه نشد: ${e.message}`);
    }
    await aiSleep(P.gap, o.signal);
  }
  if (!notes.length) throw new AIError('هیچ بخشی خلاصه نشد. ' + warns.join(' '));
  const fmt = (ns) => ns.map((n) => `## ${n.topic}\n` + n.points.map((p) => `[${p.t}] ${p.text}`).join('\n')).join('\n');
  // اگر یادداشت‌ها هنوز بلند است، سلسله‌مراتبی فشرده می‌کنیم
  for (let round = 0; round < 3 && fmt(notes).length > P.chunk * 0.8; round++) {
    o.onProgress('فشرده‌سازی یادداشت‌ها…', (chunks.length) / steps);
    const groups = []; let cur = [], len = 0;
    for (const n of notes) { const l = fmt([n]).length; if (cur.length && len + l > P.chunk * 0.7) { groups.push(cur); cur = []; len = 0; } cur.push(n); len += l; }
    if (cur.length) groups.push(cur);
    const next = [];
    for (const g of groups) {
      if (g.length === 1) { next.push(g[0]); continue; }
      try { const r = await aiJSON(o.cfg, AI_SYS, aiCompressPrompt(fmt(g), L), base); if (r.points && r.points.length) next.push({ topic: String(r.topic || g[0].topic), points: r.points.map((p) => ({ t: Math.round(+p.t) || g[0].points[0].t, text: String(p.text) })) }); else next.push(...g); } catch (e) { if (e.name === 'AbortError' || e.fatal) throw e; next.push(...g); }
      await aiSleep(P.gap, o.signal);
    }
    if (next.length >= notes.length) break;
    notes = next;
  }
  o.onProgress('ساخت خلاصه نهایی…', (chunks.length + 1) / steps);
  const r = await aiJSON(o.cfg, AI_SYS, aiReducePrompt(fmt(notes), L, o.style, dur), base);
  const lo = o.cues.length ? o.cues[0][0] : 0;
  const outline = (r.outline || []).filter((x) => x && x.title).map((x) => ({
    t: Math.max(lo, Math.min(dur, Number.isFinite(+x.t) ? Math.round(+x.t) : lo)), title: String(x.title), summary: String(x.summary || ''),
  })).sort((a, b) => a.t - b.t);
  o.onProgress('تمام شد', 1);
  return {
    tldr: String(r.tldr || ''), outline, takeaways: (r.takeaways || []).map(String).filter(Boolean),
    keywords: [...kw.values()].slice(0, 40), warns, style: o.style,
    provider: o.cfg.provider, model: AI_WEB_SITES[o.cfg.provider] ? `${AI_WEB_SITES[o.cfg.provider].name} (نشست وب)` : ((o.cfg[o.cfg.provider] || {}).model || 'Gemini Nano'), at: Date.now(),
  };
}

/* ------------------------------ تولید سوال ------------------------------ */
function aiValidate(q, T, cues) {
  if (!q || typeof q !== 'object' || !q.q || !q.evidence) return null;
  const type = String(q.type || '').toLowerCase();
  const out = { type, q: String(q.q).trim(), evidence: String(q.evidence).trim(), explanation: String(q.explanation || '').trim() };
  if (type === 'mcq') {
    const opts = (q.options || []).map((x) => String(x).trim()).filter(Boolean);
    if (opts.length !== 4 || new Set(opts.map(aiNorm)).size !== 4) return null;
    let a = q.answer;
    if (typeof a === 'string' && /^\d$/.test(a.trim())) a = +a;
    if (typeof a === 'string') a = opts.findIndex((o) => aiNorm(o) === aiNorm(a));
    if (!Number.isInteger(a) || a < 0 || a > 3) return null;
    out.options = opts; out.answer = a;
  } else if (type === 'tf') {
    let a = q.answer;
    if (typeof a === 'string') a = a.trim().toLowerCase() === 'true' ? true : a.trim().toLowerCase() === 'false' ? false : null;
    if (typeof a !== 'boolean') return null;
    out.answer = a;
  } else if (type === 'cloze') {
    const a = String(q.answer == null ? '' : q.answer).trim();
    if (!a || !/_{2,}/.test(out.q) || !aiNorm(out.evidence).includes(aiNorm(a))) return null;
    out.answer = a;
  } else if (type === 'short') {
    const a = String(q.answer == null ? '' : q.answer).trim();
    if (!a) return null;
    out.answer = a;
  } else return null;
  const loc = aiLocate(out.evidence, T);
  if (!loc) return null; // شاهد در زیرنویس نیست → حذف
  out.ci = T.cue[loc.i];
  out.t = Math.round(cues[out.ci][0]);
  out.exact = loc.score === 1;
  const d = String(q.difficulty || '').toLowerCase();
  out.difficulty = ['easy', 'medium', 'hard'].includes(d) ? d : 'medium';
  return out;
}

// o: {cues, lang, cfg, n, difficulty, types[], level, verify, onProgress, signal}
async function aiQuiz(o) {
  const P = AI_PROVIDERS[o.cfg.provider], L = aiLangName(o.lang);
  let chunks = aiChunks(o.cues, P.chunk);
  const want = Math.ceil(o.n * 1.5);
  if (chunks.length > want) { // انتخاب تکه‌های هم‌فاصله برای پوشش کل ویدیو
    const pick = [], step = chunks.length / want;
    for (let i = 0; i < want; i++) pick.push(chunks[Math.floor(i * step)]);
    chunks = pick;
  }
  const per = Math.max(1, Math.ceil(want / chunks.length));
  const base = { signal: o.signal, lang: o.lang, onWait: (ms) => o.onProgress(`محدودیت نرخ ارائه‌دهنده؛ ${Math.round(ms / 1000)} ثانیه صبر…`), onDownload: (p) => o.onProgress(`دانلود مدل: ${Math.round((p && typeof p === 'object' ? p.loaded : p) * 100)}٪`) };
  const byChunk = [], warns = [];
  const steps = chunks.length + (o.verify ? 1 : 0);
  for (let k = 0; k < chunks.length; k++) {
    o.onProgress(`ساخت سوال از بخش ${k + 1} از ${chunks.length}`, k / steps);
    const list = [];
    try {
      const r = await aiJSON(o.cfg, AI_SYS, aiQuizPrompt(chunks[k].lines.join('\n'), L, per, o.difficulty, o.types, o.level), base);
      const T = aiTokens(o.cues, chunks[k].a, chunks[k].b);
      let rej = 0;
      for (const q of r.questions || []) {
        const v = aiValidate(q, T, o.cues);
        if (!v || !o.types.includes(v.type)) { rej++; continue; }
        if (o.difficulty !== 'mixed') v.difficulty = o.difficulty;
        if (list.some((x) => x.ci === v.ci && x.type === v.type)) continue;
        list.push(v);
      }
      if (rej) warns.push(`بخش ${k + 1}: ${rej} سوال بدون شاهد معتبر در زیرنویس حذف شد`);
    } catch (e) {
      if (e.name === 'AbortError' || e.fatal) throw e;
      warns.push(`بخش ${k + 1} ناموفق: ${e.message}`);
    }
    byChunk.push(list);
    await aiSleep(P.gap, o.signal);
  }
  // انتخاب نوبتی از بخش‌ها تا پوشش یکنواخت
  let picked = [];
  for (let round = 0; picked.length < want; round++) {
    let any = false;
    for (const l of byChunk) if (l[round]) { picked.push(l[round]); any = true; }
    if (!any) break;
  }
  // بازبینی: مدل فقط با شاهد به سوال جواب می‌دهد؛ ناهمخوان = حذف
  if (o.verify) {
    const vs = picked.filter((x) => x.type !== 'short');
    for (let i = 0; i < vs.length; i += 8) {
      const batch = vs.slice(i, i + 8);
      o.onProgress('بازبینی دقت سوال‌ها با شاهد…', (chunks.length + i / vs.length) / steps);
      try {
        const r = await aiJSON(o.cfg, AI_SYS, aiVerifyPrompt(batch), base);
        const ans = new Map((r.answers || []).map((x) => [+x.i, x.a]));
        batch.forEach((q, k) => {
          if (!ans.has(k)) return;
          const a = ans.get(k);
          if (a === null || a === undefined) { q.drop = true; return; }
          let ok;
          if (q.type === 'mcq') ok = +a === q.answer;
          else if (q.type === 'tf') ok = (String(a).toLowerCase() === 'true') === q.answer;
          else ok = aiNorm(a) === aiNorm(q.answer);
          if (ok) q.verified = true; else q.drop = true;
        });
      } catch (e) { if (e.name === 'AbortError' || e.fatal) throw e; warns.push('بازبینی یک دسته ناموفق بود؛ سوال‌ها بدون بازبینی ماندند.'); }
      await aiSleep(P.gap, o.signal);
    }
    const before = picked.length;
    picked = picked.filter((q) => !q.drop);
    if (before !== picked.length) warns.push(`${before - picked.length} سوال در بازبینی (ناهمخوانی پاسخ با شاهد) حذف شد`);
  }
  picked = picked.slice(0, o.n).map((q, i) => Object.assign(q, { id: Date.now().toString(36) + i, level: o.level }));
  o.onProgress('تمام شد', 1);
  return { questions: picked, warns };
}

async function aiListModels(cfg, provider) {
  if (provider === 'gemini') {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': cfg.gemini.key } });
    if (!r.ok) throw aiHttpError(r, await r.text());
    return ((await r.json()).models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => m.name.replace(/^models\//, ''));
  }
  if (provider === 'groq') {
    const r = await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: 'Bearer ' + cfg.groq.key } });
    if (!r.ok) throw aiHttpError(r, await r.text());
    return ((await r.json()).data || []).map((m) => m.id).filter((id) => !/whisper|guard|tts|orpheus|embed/i.test(id));
  }
  if (provider === 'openrouter') {
    const r = await fetch('https://openrouter.ai/api/v1/models');
    if (!r.ok) throw aiHttpError(r, await r.text());
    return ['openrouter/free'].concat(((await r.json()).data || []).map((m) => m.id).filter((id) => id.endsWith(':free')));
  }
  if (provider === 'custom') {
    const h = cfg.custom.key ? { Authorization: 'Bearer ' + cfg.custom.key } : {};
    const r = await fetch(cfg.custom.base.replace(/\/+$/, '') + '/models', { headers: h });
    if (!r.ok) throw aiHttpError(r, await r.text());
    return ((await r.json()).data || []).map((m) => m.id);
  }
  return [];
}

Object.assign(globalThis, {
  AI_DEFAULT_CFG, AI_PROVIDERS, AI_WEB_SITES, AIError,
  aiLoadCfg, aiSaveCfg, aiLangName, aiNanoOptions, aiNanoAvailability, aiSubtitleTranslationPlan, aiBuildSubtitleTermIndex,
  aiCall, aiParseJSON, aiJSON, aiTranslateSubtitleBatch, aiTranslateSubtitleDocument, aiAssertCompleteFinishReason,
  aiChunks, aiNorm, aiTokens, aiLocate, aiValidate, aiSummarize, aiQuiz, aiListModels, aiProtectSubtitleCue, aiRestoreSubtitleMarkers,
});
globalThis.__YTS_AI_LIB__ = true;

if (typeof module !== 'undefined') module.exports = { aiParseJSON, aiChunks, aiTokens, aiLocate, aiValidate, aiNorm, aiNanoOptions, aiAssertCompleteFinishReason, aiValidateSubtitleTranslations, aiSubtitleProfile, aiSubtitleTranslationPlan, aiBuildSubtitleTermIndex, aiProtectSubtitleCue, aiRestoreSubtitleMarkers, aiTranslateSubtitleBatch, aiTranslateSubtitleDocument, aiSubtitleSrtTimestamp, aiParseSrtResponse, aiValidateTranslatedSrt, aiSubtitleCompletionMarker, aiRequireSubtitleCompletionMarker, aiSplitSubtitleDocumentRows, aiParseSrtLenient, aiRestoreMarkersTolerant, aiExtractTranslatedCues, aiLocateMarker, AI_WEB_SITES , aiWebChat, aiExtractTranslatedCues, aiParseSrtLenient, aiSubtitleCompletionMarker };
})();
