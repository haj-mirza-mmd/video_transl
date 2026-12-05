(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const vid = new URLSearchParams(location.search).get('v');
  let tx = null, cfg = null, tl = 'fa';
  let data = { summary: null, questions: [], history: [] };
  let showTr = false;
  let abort = null;

  const sourceUrl = () => (tx && tx.url) || `https://www.youtube.com/watch?v=${encodeURIComponent(vid || '')}`;
  const sourceLink = (t) => {
    const url = sourceUrl();
    try {
      const u = new URL(url);
      if (/(^|\.)youtube\.com$/i.test(u.hostname) || u.hostname === 'youtu.be') {
        if (/^\/(?:embed)\//.test(u.pathname)) u.searchParams.set('start', String(Math.max(0, Math.round(t))));
        else u.searchParams.set('t', `${Math.max(0, Math.round(t))}s`);
      }
      else if (/\.(mp4|webm|ogv|m4v)$/i.test(u.pathname)) u.hash = `t=${Math.max(0, Math.round(t))}`;
      return u.toString();
    } catch (_) { return url; }
  };
  const fmt = (s) => { s = Math.round(s); return Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  const fileSafe = (s) => String(s || 'video-study').normalize('NFKC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, '-').slice(0, 72) || 'video-study';
  const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const stamp = (ms) => ms ? new Date(ms).toLocaleString() : '—';
  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
  function currentTitle() { return (tx && tx.title) || vid || 'Video study'; }
  function summaryMarkdown() {
    const s = data.summary;
    if (!s) return '# خلاصه‌ای برای این ویدیو وجود ندارد.\n';
    const lines = [`# ${currentTitle()}`, '', `- ویدیو: ${sourceLink(0)}`, `- ارائه‌دهنده: ${AI_PROVIDERS[s.provider]?.name || s.provider} / ${s.model || ''}`, `- زمان ساخت: ${stamp(s.at)}`, '', '## خلاصه کوتاه', '', s.tldr || '', '', '## فهرست مطالب'];
    for (const it of s.outline || []) lines.push(`- [${fmt(it.t)}](${sourceLink(it.t)}) **${it.title}** — ${it.summary || ''}`);
    if (s.takeaways && s.takeaways.length) lines.push('', '## نکات کلیدی', '', ...s.takeaways.map((x) => `- ${x}`));
    if (s.keywords && s.keywords.length) lines.push('', '## واژگان کلیدی', '', ...s.keywords.map((x) => `- **${x.word}** — ${fmt(x.t)}`));
    if (s.warns && s.warns.length) lines.push('', '## هشدارهای پردازش', '', ...s.warns.map((x) => `- ${x}`));
    return lines.join('\n') + '\n';
  }
  function questionsMarkdown() {
    const lines = [`# بانک سوال — ${currentTitle()}`, '', `- ویدیو: ${sourceLink(0)}`, `- تعداد سوال: ${data.questions.length}`, `- ارائه‌دهنده: ${data.quizMeta ? data.quizMeta.model : 'نامشخص'}`, `- زمان ساخت: ${stamp(data.quizMeta && data.quizMeta.at)}`, ''];
    data.questions.forEach((q, i) => {
      const answer = q.type === 'mcq' ? q.options[q.answer] : q.type === 'tf' ? (q.answer ? 'True' : 'False') : q.answer;
      lines.push(`## ${i + 1}. ${q.q}`, '', `- نوع: ${q.type} | سختی: ${q.difficulty} | زمان: [${fmt(q.t)}](${sourceLink(q.t)})`);
      if (q.options) q.options.forEach((v, j) => lines.push(`  - ${String.fromCharCode(65 + j)}. ${v}`));
      lines.push(`- **پاسخ:** ${answer}`, `- **شاهد:** “${q.evidence}”`);
      if (q.explanation) lines.push(`- توضیح: ${q.explanation}`);
      if (q.verified) lines.push('- بازبینی شاهد: موفق');
      lines.push('');
    });
    return lines.join('\n');
  }
  function quizExportObject() {
    return {
      schema: 'yt-subtitle-translator.quiz.v1', exportedAt: new Date().toISOString(),
      video: { id: vid, title: currentTitle(), url: sourceLink(0), language: tx && tx.lang || null },
      generation: data.quizMeta || null, questions: data.questions,
    };
  }
  function quizCsv() {
    const columns = ['number', 'type', 'difficulty', 'question', 'option_a', 'option_b', 'option_c', 'option_d', 'answer', 'evidence', 'explanation', 'seconds', 'source_url', 'verified'];
    const cell = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""').replace(/\r?\n/g, ' ') + '"';
    const rows = data.questions.map((q, i) => {
      const answer = q.type === 'mcq' ? q.options[q.answer] : q.type === 'tf' ? (q.answer ? 'True' : 'False') : q.answer;
      return [i + 1, q.type, q.difficulty, q.q, ...(q.options || []).concat(['', '', '', '']).slice(0, 4), answer, q.evidence, q.explanation, q.t, sourceLink(q.t), q.verified ? 'yes' : 'no'];
    });
    return '\uFEFF' + [columns, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
  }
  function printableHtml() {
    const s = data.summary;
    const summaryPart = s ? `<section><h2>خلاصه کوتاه</h2><p>${escapeHtml(s.tldr)}</p><h2>فهرست مطالب</h2><ol>${(s.outline || []).map((it) => `<li><a href="${escapeHtml(sourceLink(it.t))}">${escapeHtml(fmt(it.t))}</a> <b>${escapeHtml(it.title)}</b><p>${escapeHtml(it.summary)}</p></li>`).join('')}</ol><h2>نکات کلیدی</h2><ul>${(s.takeaways || []).map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul></section>` : '';
    const quizPart = data.questions.length ? `<section><h2>بانک سوال (${data.questions.length})</h2>${data.questions.map((q, i) => {
      const answer = q.type === 'mcq' ? q.options[q.answer] : q.type === 'tf' ? (q.answer ? 'True' : 'False') : q.answer;
      return `<article><h3>${i + 1}. ${escapeHtml(q.q)}</h3><p class="meta">${escapeHtml(q.type)} · ${escapeHtml(q.difficulty)} · ${escapeHtml(fmt(q.t))}</p>${q.options ? `<ol type="A">${q.options.map((v) => `<li>${escapeHtml(v)}</li>`).join('')}</ol>` : ''}<p><b>پاسخ:</b> ${escapeHtml(answer)}</p><blockquote><b>شاهد:</b> ${escapeHtml(q.evidence)}</blockquote><p>${escapeHtml(q.explanation || '')}</p></article>`;
    }).join('')}</section>` : '';
    const source = `<p class="meta">${escapeHtml(sourceLink(0))} · ${escapeHtml(tx && tx.lang || '')} · خروجی ${escapeHtml(stamp(Date.now()))}</p>`;
    return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(currentTitle())} — گزارش مطالعه</title><style>body{font:16px/1.9 system-ui,Tahoma,sans-serif;max-width:900px;margin:40px auto;padding:0 24px;color:#202124}h1,h2{line-height:1.4}h1{border-bottom:3px solid #444;padding-bottom:14px}h2{margin-top:32px;border-bottom:1px solid #ddd;padding-bottom:7px}a{color:#1558a6;text-decoration:none}.meta{color:#666;font-size:13px;direction:ltr;text-align:left;overflow-wrap:anywhere}article{border:1px solid #ddd;border-radius:10px;padding:12px 18px;margin:14px 0;break-inside:avoid}blockquote{border-right:4px solid #888;margin:12px 0;padding:4px 14px;background:#f6f6f6}li{margin:6px 0}@media print{body{max-width:none;margin:0;padding:0;font-size:11pt}a{color:inherit}section{break-before:auto}article{break-inside:avoid}h2{break-after:avoid}}</style></head><body><h1>${escapeHtml(currentTitle())}</h1>${source}${summaryPart}${quizPart}</body></html>`;
  }
  function exportStudyBundle() {
    const bundle = {
      schema: 'yt-subtitle-translator.study.v1', exportedAt: new Date().toISOString(),
      video: { id: vid, title: currentTitle(), url: sourceLink(0), language: tx && tx.lang || null },
      summary: data.summary, quiz: quizExportObject(), history: data.history || [],
    };
    downloadFile(`${fileSafe(currentTitle())}-study.json`, JSON.stringify(bundle, null, 2), 'application/json;charset=utf-8');
  }
  const isRtl = (l) => YTS_RTL.has(String(l).split('-')[0]);
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const saveData = () => chrome.storage.local.set({ ['ai:' + vid]: data });

  /* --------------------------- ترجمه فارسی (گوگل ترنسلیت) --------------------------- */
  const trCache = new Map();
  let trQ = [], trTimer = null;
  const trSend = (q) => chrome.runtime.sendMessage({ type: 'translate', q, sl: (tx && tx.lang) || 'auto', tl }).catch(() => null);
  async function trMany(arr) {
    const out = new Array(arr.length).fill('');
    const need = [];
    arr.forEach((t, i) => { if (!t) return; if (trCache.has(t)) out[i] = trCache.get(t); else need.push(i); });
    const trSettings = await chrome.storage.sync.get(YTS_DEFAULTS);
    if (trSettings.translationEngine === 'ai') {
      const sourceUrlHost = (() => { try { return new URL((tx && tx.url) || '').hostname.replace(/^www\./, ''); } catch (_) { return ''; } })();
      const isMitSource = /(^|\.)ocw\.mit\.edu$|(^|\.)openlearninglibrary\.mit\.edu$/i.test(sourceUrlHost);
      const profile = {
        domain: trSettings.translationDomain && trSettings.translationDomain !== 'auto' ? trSettings.translationDomain : 'general-academic',
        collection: trSettings.translationCollection || (isMitSource ? 'MIT OpenCourseWare' : sourceUrlHost),
        course: trSettings.translationCourse || currentTitle(),
        period: trSettings.translationPeriod || '',
        focus: trSettings.translationFocus || (isMitSource ? 'MIT university course; preserve technical terms, formulas, definitions, and argument structure.' : ''),
        glossary: trSettings.translationGlossary || '',
        termIndex: typeof aiBuildSubtitleTermIndex === 'function' ? aiBuildSubtitleTermIndex((tx && tx.cues) || []) : '',
      };
      const aiCfg = await aiLoadCfg();
      const plan = aiSubtitleTranslationPlan(aiCfg);
      const batchSize = Math.max(4, Math.min(32, plan.batchSize || 16));
      const batches = [];
      for (let k = 0; k < need.length; k += batchSize) batches.push(need.slice(k, k + batchSize));
      let cursor = 0;
      const workers = Array.from({ length: Math.min(plan.concurrency || 1, batches.length || 1) }, async () => {
        while (cursor < batches.length) {
          const indexes = batches[cursor++];
          const items = indexes.map((j) => ({
            id: j + 1, start: 0, end: 0, text: arr[j],
            before: arr.slice(Math.max(0, j - 2), j).join(' ').slice(-220), after: arr.slice(j + 1, Math.min(arr.length, j + 3)).join(' ').slice(0, 220),
          }));
          try {
            const result = await aiTranslateSubtitleBatch(items, {
              sourceLang: (tx && tx.lang) || 'auto', targetLang: tl,
              quality: trSettings.translationQuality || 'balanced', profile,
            });
            if (!result || !Array.isArray(result.translations) || result.translations.length !== indexes.length) throw new Error('تعداد ترجمه با زیرنویس تطبیق ندارد.');
            indexes.forEach((j, n) => { out[j] = result.translations[n] || ''; trCache.set(arr[j], out[j]); });
          } catch (error) {
            console.warn('AI subtitle translation failed in study view:', error);
            indexes.forEach((j) => { out[j] = ''; });
          }
        }
      });
      await Promise.all(workers);
      return out;
    }
    let i = 0;
    while (i < need.length) {
      const batch = []; let len = 0;
      while (i < need.length && batch.length < 20 && len + encodeURIComponent(arr[need[i]]).length < 3000) { batch.push(need[i]); len += encodeURIComponent(arr[need[i]]).length + 3; i++; }
      if (!batch.length) batch.push(need[i++]);
      const r = await trSend(batch.map((j) => arr[j].replace(/\s*\n\s*/g, ' ')).join('\n'));
      let lines = r && r.ok ? r.text.split('\n').map((s) => s.trim()) : null;
      if (!lines || lines.length !== batch.length) {
        lines = [];
        for (const j of batch) { const rr = await trSend(arr[j]); lines.push(rr && rr.ok ? rr.text.trim() : ''); }
      }
      batch.forEach((j, k) => { trCache.set(arr[j], lines[k]); out[j] = lines[k]; });
    }
    return out;
  }
  function trLazy(text) { // دسته‌بندی خودکار درخواست‌های هم‌زمان
    return new Promise((res) => {
      trQ.push({ text, res });
      clearTimeout(trTimer);
      trTimer = setTimeout(async () => {
        const q = trQ; trQ = [];
        const outs = await trMany(q.map((x) => x.text));
        q.forEach((x, k) => x.res(outs[k]));
      }, 40);
    });
  }
  // زیر هر متن، ترجمه فارسی را (در صورت روشن بودن) اضافه می‌کند
  function withTr(parent, text, cls) {
    const d = h('div', 'trl ' + (cls || ''));
    d.dir = isRtl(tl) ? 'rtl' : 'ltr';
    d.dataset.src = text;
    parent.appendChild(d);
    if (showTr && text) trLazy(text).then((t) => { d.textContent = t; });
    return d;
  }
  function fillAllTr(root) {
    root.querySelectorAll('.trl[data-src]').forEach((d) => { if (!d.textContent && d.dataset.src) trLazy(d.dataset.src).then((t) => { d.textContent = t; }); });
  }

  /* ------------------------------- راه‌اندازی ------------------------------- */
  document.querySelectorAll('nav button').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b));
      document.querySelectorAll('main > section').forEach((s) => (s.hidden = s.id !== 'tab-' + b.dataset.tab));
    };
  });
  $('#showTr').onchange = (e) => { showTr = e.target.checked; chrome.storage.local.set({ study_showTr: showTr }); fillAllTr(document); if (!showTr) document.querySelectorAll('.trl').forEach((d) => (d.textContent = '')); };

  async function init() {
    const storedCfg = (await chrome.storage.local.get('ai_cfg')).ai_cfg || {};
    cfg = await aiLoadCfg();
    const s = await chrome.storage.sync.get({ tl: 'fa' });
    tl = s.tl;
    showTr = !!(await chrome.storage.local.get('study_showTr')).study_showTr;
    $('#showTr').checked = showTr;

    if (!vid) { refreshHealth(); return listVideos(); }
    const k = 'tx:' + vid;
    tx = (await chrome.storage.local.get(k))[k];
    if (!tx) {
      refreshHealth();
      const nv = $('#noVideo'); nv.hidden = false;
      nv.textContent = 'زیرنویس این ویدیو هنوز ذخیره نشده است. ویدیو را در صفحه اصلی با افزونه فعال باز کنید تا ترک زیرنویس دریافت شود، سپس دوباره دکمه 🧠 را بزنید.';
      document.querySelectorAll('main > section').forEach((x) => (x.hidden = true));
      return;
    }
    $('#vTitle').textContent = tx.title || vid;
    document.title = '🧠 ' + (tx.title || vid);
    const ak = 'ai:' + vid;
    const saved = (await chrome.storage.local.get(ak))[ak];
    if (saved) data = Object.assign(data, saved);
    // First run: prefer the already-ready local Nano model unless the user has saved a provider choice.
    if (!storedCfg.provider) {
      const nano = await aiNanoAvailability(tx && tx.lang || 'en', tl);
      if (nano.state === 'available') { cfg.provider = 'nano'; await aiSaveCfg(cfg); }
    }
    refreshHealth();
    renderSummary(); renderBank(); renderTx('');
    if (!(await hasAnyKey())) $('#openCfg').click();
  }

  async function listVideos() {
    document.querySelectorAll('main > section').forEach((x) => (x.hidden = true));
    const nv = $('#noVideo'); nv.hidden = false; nv.textContent = '';
    const { tx_index = [] } = await chrome.storage.local.get('tx_index');
    if (!tx_index.length) { nv.textContent = 'ابتدا یک ویدیو را در سایتی که مجوز دسترسی آن را داده‌اید باز کنید؛ پس از بارگذاری زیرنویس، دکمه 🧠 روی پلیر را بزنید.'; return; }
    nv.appendChild(h('h3', null, 'ویدیوهای ذخیره‌شده'));
    const keys = tx_index.map((v) => 'tx:' + v);
    const o = await chrome.storage.local.get(keys);
    for (const v of tx_index.slice().reverse()) {
      const t = o['tx:' + v];
      if (!t) continue;
      const a = h('a', 'btn ghost', t.title || v);
      a.href = 'study.html?v=' + v;
      nv.append(a, h('br'));
    }
  }

  async function hasAnyKey() {
    const p = cfg.provider;
    if (p === 'nano') {
      const state = await aiNanoAvailability(tx && tx.lang || 'en', tl);
      return !['unsupported', 'unavailable', 'error'].includes(state.state);
    }
    if (p === 'custom') return !!cfg.custom.model;
    if (AI_WEB_SITES[p]) {
      const state = await chrome.runtime.sendMessage({ type: 'webAIStatus', provider: p }).catch(() => null);
      return !!state && state.state === 'ready';
    }
    return !!(cfg[p] && cfg[p].key);
  }

  /* ------------------------------- تنظیمات ------------------------------- */
  const dlg = $('#cfgDlg');
  const cProv = $('#cProv');
  for (const [k, v] of Object.entries(AI_PROVIDERS)) { const o = h('option', null, v.name); o.value = k; cProv.appendChild(o); }
  function showProvPanel() {
    dlg.querySelectorAll('.pp').forEach((p) => (p.hidden = p.dataset.p !== cProv.value));
    $('#mlist').textContent = ''; $('#cMsg').textContent = '';
    const isWeb = !!AI_WEB_SITES[cProv.value];
    $('#cModels').hidden = isWeb;
    $('#cTest').textContent = isWeb ? 'تست ارسال و دریافت' : 'تست اتصال';
    if (isWeb) refreshOneWebStatus(cProv.value);
    if (cProv.value === 'nano') refreshNanoStatus();
  }
  cProv.onchange = showProvPanel;
  $('#openCfg').onclick = () => {
    cProv.value = cfg.provider;
    $('#gKey').value = cfg.gemini.key; $('#gModel').value = cfg.gemini.model;
    $('#rKey').value = cfg.groq.key; $('#rModel').value = cfg.groq.model;
    $('#oKey').value = cfg.openrouter.key; $('#oModel').value = cfg.openrouter.model;
    $('#cBase').value = cfg.custom.base; $('#cKey').value = cfg.custom.key; $('#cModel').value = cfg.custom.model;
    showProvPanel();
    dlg.showModal();
  };
  function readCfg() {
    const c = JSON.parse(JSON.stringify(cfg));
    c.provider = cProv.value;
    c.gemini = { key: $('#gKey').value.trim(), model: $('#gModel').value.trim() };
    c.groq = { key: $('#rKey').value.trim(), model: $('#rModel').value.trim() };
    c.openrouter = { key: $('#oKey').value.trim(), model: $('#oModel').value.trim() };
    c.custom = { base: $('#cBase').value.trim(), key: $('#cKey').value.trim(), model: $('#cModel').value.trim() };
    return c;
  }
  async function ensureCustomPerm(c) {
    if (c.provider !== 'custom') return true;
    try {
      const u = new URL(c.custom.base);
      if (['localhost', '127.0.0.1'].includes(u.hostname)) return true;
      return await chrome.permissions.request({ origins: [u.origin + '/*'] });
    } catch (e) { return false; }
  }

  const WEB_STATE_LABELS = {
    ready: '✓ کادر گفتگو فعال و آماده ارسال', permission_missing: 'مجوز سایت صادر نشده', debugger_permission_missing: 'مجوز قدرتمند CDP هنگام نصب تأیید نشده؛ افزونه را Reload کنید', tab_closed: 'تب بسته است',
    login_flow: 'در انتظار تکمیل ورود', needs_login: 'نیازمند ورود با ایمیل', loading: 'در حال بارگذاری سایت',
    page_loading: 'سایت باز شده؛ رابط گفتگو در حال آماده‌شدن است', bridge_loading: 'صفحه آماده است؛ کانال افزونه در حال اتصال است', site_load_failed: 'خود سایت در Chrome بارگذاری نشده است؛ مشکل شبکه/دسترسی است', page_loaded: 'صفحه بارگذاری شده؛ کادر گفتگو هنوز بررسی نشده است', timeout: 'زمان انتظار برای آماده‌شدن رابط تمام شد', probe_cleanup_failed: 'نشانه آزمایشی پاک نشد؛ ارسال مسدود است', editor_not_found: 'اسکن DOM و Accessibility فیلد قابل‌تأیید پیدا نکرد', draft_conflict: 'در کادر گفتگو پیش‌نویس وجود دارد؛ ابتدا آن را خالی کنید', bridge_error: 'خطای اتصال افزونه به صفحه', request_review_required: 'پاسخ قبلی قابل‌تأیید نبود؛ تب هوش مصنوعی را Reload کنید', unsupported: 'پشتیبانی نمی‌شود', error: 'خطا',
  };
  function webStateText(result) {
    const state = result && result.state || 'error';
    if (state === 'ready') {
      const input = result.inputMethod === 'cdp-input' || result.inputMethod === 'cdp-accessibility-live-marker' ? 'ورودی واقعی Chrome تأیید شد'
        : 'ویرایشگر با نشانه آزمایشی تأیید شد';
      const method = result.submitMethod === 'button' ? 'دکمه ارسال پیدا شد'
        : result.submitMethod === 'form' ? 'فرم ارسال پیدا شد'
        : (result.submitMethod === 'cdp-accessibility-editor' || result.submitMethod === 'cdp-enter') ? 'ارسال از مسیر صفحه‌کلید CDP آماده است' : 'ارسال جایگزین آماده است';
      return '✓ ' + input + ' — ' + method;
    }
    return WEB_STATE_LABELS[state] || (result && result.message) || state;
  }
  function setWebLabel(provider, result) {
    const el = $('#webStatus-' + provider);
    if (!el) return;
    const state = result && result.state || 'error';
    el.textContent = webStateText(result);
    el.dataset.state = state;
    el.title = result && result.message || '';
  }
  async function refreshOneWebStatus(provider) {
    try {
      const result = await chrome.runtime.sendMessage({ type: 'webAIStatus', provider });
      setWebLabel(provider, result);
      return result;
    } catch (error) {
      const result = { state: 'error', message: error.message };
      setWebLabel(provider, result);
      return result;
    }
  }
  const webConnectRuns = new Map();
  const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const webStatusRuns = new Map();
  async function pollWebProvider(provider, maxWaitMs = 90000) {
    if (webStatusRuns.has(provider)) return webStatusRuns.get(provider);
    const run = (async () => {
      const started = Date.now();
      let attempt = 0;
      let last = null;
      while (Date.now() - started < maxWaitMs) {
        last = await refreshOneWebStatus(provider);
        const state = last && last.state;
        if (['ready', 'needs_login', 'login_flow', 'permission_missing', 'draft_conflict', 'request_review_required', 'probe_cleanup_failed', 'unsupported', 'unsupported_page', 'site_load_failed', 'bridge_error', 'error'].includes(state)) return last;
        if (state === 'editor_not_found' && last.final === true) return last;
        // editor_not_found is not terminal until the page-side hydration window ends.
        attempt++;
        if (labelExists(provider)) {
          const label = $('#webStatus-' + provider);
          if (label) label.textContent = `${WEB_STATE_LABELS[state] || (last && last.message) || 'در حال آماده‌سازی'} — پایش ${attempt}`;
        }
        const suggested = Number(last && last.retryAfterMs) || 0;
        const backoff = Math.min(6000, 1000 * Math.pow(1.35, Math.min(attempt, 8)));
        await waitMs(Math.max(700, Math.min(6000, suggested || backoff)));
      }
      if (last && ['page_loading', 'loading', 'bridge_loading', 'editor_not_found', 'bridge_error'].includes(last.state)) {
        return { ...last, state: last.state === 'editor_not_found' ? 'editor_not_found' : 'page_loading', message: `${last.message || 'رابط گفتگو آماده نشد.'} — مهلت پایش پایان یافت؛ درخواست تکراری دیگری اجرا نشد.` };
      }
      return last || { provider, state: 'timeout', message: 'مهلت انتظار برای آماده‌شدن سایت تمام شد.' };
    })();
    webStatusRuns.set(provider, run);
    try { return await run; } finally { webStatusRuns.delete(provider); }
  }
  function labelExists(provider) { return !!$('#webStatus-' + provider); }
  async function connectWebProvider(provider) {
    const site = AI_WEB_SITES[provider];
    if (!site) return;
    if (webConnectRuns.has(provider)) return webConnectRuns.get(provider);
    const run = (async () => {
      const label = $('#webStatus-' + provider);
      if (label) label.textContent = 'در حال درخواست مجوز سایت…';
      try {
        // This permission request runs directly in the user-click handler.
        const granted = await chrome.permissions.request({ origins: site.permissionOrigins || [site.origin + '/*'] });
        const canonicalGranted = await chrome.permissions.contains({ origins: [site.origin + '/*'] });
        if (!canonicalGranted) throw new Error('مجوز دامنه اصلی این سرویس تأیید نشد. اگر مجوز را رد کرده‌اید، از تنظیمات Site access در صفحه افزونه آن را فعال کنید.');
        const result = await chrome.runtime.sendMessage({ type: 'webAIConnect', provider });
        if (!result || !result.ok) throw new Error((result && result.error) || 'تب ورود باز نشد.');
        if (label) { label.textContent = 'سایت باز شد؛ منتظر بارگذاری کامل و آماده‌شدن رابط گفتگو هستم…'; label.dataset.state = 'loading'; }
        const finalState = await pollWebProvider(provider, 90000);
        setWebLabel(provider, finalState);
        return finalState;
      } catch (error) {
        const result = { state: 'error', message: error.message || String(error) };
        setWebLabel(provider, result);
        return result;
      } finally {
        webConnectRuns.delete(provider);
      }
    })();
    webConnectRuns.set(provider, run);
    return run;
  }
  document.querySelectorAll('[data-web-connect]').forEach((button) => {
    button.addEventListener('click', () => connectWebProvider(button.dataset.webConnect));
  });
  document.querySelectorAll('[data-web-check]').forEach((button) => {
    button.addEventListener('click', () => pollWebProvider(button.dataset.webCheck, 25000));
  });

  // chrome.debugger is a required manifest permission (Chrome does not support it as optional).
  const cdpEnableButton = $('#enableChatgptCdp');
  const cdpEnableStatus = $('#chatgptCdpStatus');
  async function refreshCdpEnableStatus() {
    if (!cdpEnableStatus) return;
    const granted = await chrome.permissions.contains({ permissions: ['debugger'] }).catch(() => false);
    cdpEnableStatus.textContent = granted
      ? '✓ مجوز CDP در نصب افزونه فعال است؛ اسکن Accessibility و ورودی واقعی Chrome در دسترس‌اند.'
      : 'مجوز CDP فعال نیست. افزونه را از chrome://extensions دوباره بارگذاری و درخواست مجوز نصب را تأیید کنید.';
    if (cdpEnableButton) cdpEnableButton.textContent = 'بررسی مجدد مجوز ویرودی Chrome';
  }
  if (cdpEnableButton) cdpEnableButton.addEventListener('click', async () => {
    await refreshCdpEnableStatus();
    await pollWebProvider('chatgpt', 25000);
  });
  chrome.permissions.onAdded.addListener(refreshCdpEnableStatus);
  chrome.permissions.onRemoved.addListener(refreshCdpEnableStatus);
  refreshCdpEnableStatus();

  async function refreshNanoStatus() {
    const result = await aiNanoAvailability(tx && tx.lang || 'en', tl);
    const inline = $('#nanoSt');
    if (inline) { inline.textContent = result.label; inline.dataset.state = result.state; }
    const health = $('#nanoHealth');
    if (health) { health.textContent = result.label; health.dataset.state = result.state; }
    return result;
  }
  async function refreshHealth() {
    const checked = $('#healthChecked');
    if (checked) checked.textContent = 'در حال بررسی…';
    const nano = await refreshNanoStatus();
    let webSummary = 'وضعیت حساب‌های وب بررسی نشد.';
    let webItems = [];
    try {
      const response = await chrome.runtime.sendMessage({ type: 'webAIStatusAll' });
      webItems = response && response.items || [];
      webItems.forEach((item) => setWebLabel(item.provider, item));
      const ready = webItems.filter((item) => item.state === 'ready').length;
      const loaded = webItems.filter((item) => item.state === 'page_loaded').length;
      webSummary = `${ready} نشست تأییدشده و ${loaded} صفحه بارگذاری‌شده از ${webItems.length} سرویس وب.`;
    } catch (error) { webSummary = 'خطا در پایش نشست‌ها: ' + error.message; }
    const web = $('#webHealth');
    if (web) {
      web.textContent = '';
      if (!webItems.length) web.appendChild(h('span', 'health-state', webSummary));
      for (const item of webItems) {
        const site = AI_WEB_SITES[item.provider];
        const row = h('div', 'web-health-item');
        const name = h('b', null, site ? site.name : item.provider);
        const status = h('span', 'health-state', webStateText(item));
        status.dataset.state = item.state;
        if (cfg && cfg.provider === item.provider) row.classList.add('is-selected');
        row.append(name, status);
        web.appendChild(row);
      }
    }
    const selected = $('#selectedHealth');
    if (selected && cfg) {
      const name = AI_PROVIDERS[cfg.provider] ? AI_PROVIDERS[cfg.provider].name : cfg.provider;
      let stateText = 'انتخاب شده';
      if (cfg.provider === 'nano') stateText = nano.label;
      else if (AI_WEB_SITES[cfg.provider]) {
        const own = webItems.find((x) => x.provider === cfg.provider);
        stateText = own ? (WEB_STATE_LABELS[own.state] || own.message || own.state) : 'وضعیت نامشخص';
      }
      selected.textContent = `انتخاب فعلی: ${name} — ${stateText}`;
    }
    if (checked) checked.textContent = 'آخرین بررسی: ' + new Date().toLocaleTimeString();
    return { nano, webSummary, webItems };
  }
  $('#healthRefresh').onclick = refreshHealth;
  $('#nanoCheck').onclick = refreshNanoStatus;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.ai_web_tabs || changes.ai_cfg)) refreshHealth();
  });
  setInterval(() => { if (document.visibilityState === 'visible') refreshHealth(); }, 10000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshHealth(); });
  $('#cModels').onclick = async () => {
    const c = readCfg(); const m = $('#cMsg');
    m.textContent = '…';
    try {
      if (AI_WEB_SITES[c.provider]) throw new Error('در حالت حساب وب، انتخاب مدل از رابط خود سایت انجام می‌شود و API فهرست مدل در دسترس نیست.');
      if (!(await ensureCustomPerm(c))) throw new Error('دسترسی به آدرس داده نشد');
      const list = await aiListModels(c, c.provider);
      $('#mlist').textContent = '';
      list.forEach((x) => { const o = document.createElement('option'); o.value = x; $('#mlist').appendChild(o); });
      m.textContent = list.length + ' مدل پیدا شد؛ روی فیلد «مدل» کلیک کنید تا فهرست باز شود.';
    } catch (e) { m.textContent = 'خطا: ' + e.message; }
  };
  $('#cTest').onclick = async () => {
    const c = readCfg(); const m = $('#cMsg');
    m.textContent = 'در حال تست…';
    try {
      if (AI_WEB_SITES[c.provider]) {
        const state = await refreshOneWebStatus(c.provider);
        if (!state || state.state !== 'ready') throw new Error((state && state.message) || 'ابتدا در تب سایت وارد شوید.');
      }
      if (!(await ensureCustomPerm(c))) throw new Error('دسترسی به آدرس داده نشد');
      const t = await aiCall(c, 'You are a test endpoint. Reply using exactly the requested text.', 'Reply with the single word OK.', { lang: 'en', temperature: 0 });
      m.textContent = '✓ پاسخ تست دریافت شد: ' + String(t).trim().slice(0, 70);
    } catch (e) { m.textContent = '✗ ' + e.message; }
  };
  $('#cSave').onclick = async (e) => {
    e.preventDefault();
    const c = readCfg();
    if (!(await ensureCustomPerm(c))) { $('#cMsg').textContent = 'دسترسی به آدرس داده نشد'; return; }
    cfg = c; await aiSaveCfg(cfg); dlg.close(); refreshHealth();
  };

  /* ------------------------------- پیشرفت ------------------------------- */
  function progressUI(prefix) {
    const box = $('#' + prefix + 'Prog'), bar = $('#' + prefix + 'Bar'), msg = $('#' + prefix + 'Msg');
    return {
      show() { box.hidden = false; bar.style.width = '0'; },
      hide() { box.hidden = true; },
      set(m, f) { msg.textContent = m; if (f != null) bar.style.width = Math.round(f * 100) + '%'; },
    };
  }
  function warnBox(id, list, isErr) {
    const w = $(id);
    w.hidden = !list.length;
    w.className = 'warn' + (isErr ? ' err' : '');
    w.textContent = '';
    list.forEach((x) => w.appendChild(h('div', null, x)));
  }
  async function hasKeyNow() {
    const p = cfg.provider;
    if (p === 'nano') {
      const state = await aiNanoAvailability(tx && tx.lang || 'en', tl);
      return !['unsupported', 'unavailable', 'error'].includes(state.state);
    }
    if (p === 'custom') return !!cfg.custom.model;
    if (AI_WEB_SITES[p]) {
      const state = await chrome.runtime.sendMessage({ type: 'webAIStatus', provider: p }).catch(() => null);
      return !!state && state.state === 'ready';
    }
    return !!(cfg[p] && cfg[p].key);
  }
  async function need() {
    if (!tx) return false;
    if (!(await hasKeyNow())) { $('#openCfg').click(); return false; }
    return true;
  }

  /* -------------------------------- خلاصه -------------------------------- */
  async function runSummary() {
    if (!(await need())) return;
    abort = new AbortController();
    const ui = progressUI('sum');
    ui.show(); warnBox('#sumWarn', []);
    $('#sumGo').hidden = true; $('#sumStop').hidden = false;
    try {
      const s = await aiSummarize({ cues: tx.cues, lang: tx.lang, cfg, style: $('#sumStyle').value, signal: abort.signal, onProgress: ui.set });
      data.summary = s; await saveData(); renderSummary();
      warnBox('#sumWarn', s.warns || []);
    } catch (e) {
      warnBox('#sumWarn', [e.name === 'AbortError' ? 'متوقف شد.' : 'خطا: ' + e.message], e.name !== 'AbortError');
    } finally { ui.hide(); $('#sumGo').hidden = false; $('#sumStop').hidden = true; }
  }
  $('#sumGo').onclick = runSummary;
  $('#sumStop').onclick = () => abort && abort.abort();

  function renderSummary() {
    const out = $('#sumOut'); out.textContent = '';
    const s = data.summary;
    if (!s) return;
    const tools = h('div', 'row export-row');
    const md = h('button', 'btn ghost', 'دانلود خلاصه (Markdown)'); md.type = 'button'; md.onclick = () => downloadFile(`${fileSafe(currentTitle())}-summary.md`, summaryMarkdown(), 'text/markdown;charset=utf-8');
    const html = h('button', 'btn ghost', 'گزارش HTML چاپ‌پذیر / PDF'); html.type = 'button'; html.onclick = () => downloadFile(`${fileSafe(currentTitle())}-study-report.html`, printableHtml(), 'text/html;charset=utf-8');
    const json = h('button', 'btn ghost', 'دانلود کل پرونده (JSON)'); json.type = 'button'; json.onclick = exportStudyBundle;
    tools.append(md, html, json); out.appendChild(tools);
    const c1 = h('div', 'sumcard'); c1.append(h('h3', null, 'خلاصه کوتاه'));
    const e1 = h('div', 'en', s.tldr); c1.appendChild(e1); withTr(c1, s.tldr);
    c1.appendChild(h('div', 'meta2', `ساخته‌شده با ${AI_PROVIDERS[s.provider] ? AI_PROVIDERS[s.provider].name : s.provider} — ${s.model}`));
    out.appendChild(c1);

    if (s.outline.length) {
      const c = h('div', 'sumcard'); c.append(h('h3', null, 'فهرست مطالب (با زمان‌بندی)'));
      const ol = h('div', 'ol');
      for (const it of s.outline) {
        const a = h('a', 't', fmt(it.t)); a.href = sourceLink(it.t); a.target = 'ytvid';
        const d = h('div'); d.append(h('div', 'ti', it.title)); d.append(h('div', 'en', it.summary));
        withTr(d, it.title + (it.summary ? ' — ' + it.summary : ''));
        ol.append(a, d);
      }
      c.appendChild(ol); out.appendChild(c);
    }
    if (s.takeaways.length) {
      const c = h('div', 'sumcard'); c.append(h('h3', null, 'نکات کلیدی'));
      const ul = h('ul', 'ul');
      for (const t of s.takeaways) { const li = h('li'); li.append(h('div', 'en', t)); withTr(li, t); ul.appendChild(li); }
      c.appendChild(ul); out.appendChild(c);
    }
    if (s.keywords && s.keywords.length) renderKeywords(out, s.keywords);
  }

  async function renderKeywords(out, kws) {
    const c = h('div', 'sumcard'); c.append(h('h3', null, 'لغات کلیدی ویدیو (برای ذخیره در لغات من)'));
    const box = h('div', 'chips'); c.appendChild(box); out.appendChild(c);
    const { vocab = {} } = await chrome.storage.local.get('vocab');
    for (const k of kws) {
      const chip = h('span', 'chip');
      const w = h('b', null, k.word);
      const mt = h('span', 'mt', '…');
      const sp = h('button', null, '🔊'); sp.onclick = () => { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(k.word); u.lang = tx.lang; speechSynthesis.speak(u); } catch (e) {} };
      const sv = h('button', null, vocab[ytsVocabKey(tx.lang, k.word)] ? '★' : '☆');
      chip.append(w, mt, sp, sv);
      box.appendChild(chip);
      let info = null;
      chrome.runtime.sendMessage({ type: 'lookup', q: k.word, sl: tx.lang, tl, phrase: false }).then((r) => {
        if (r && r.ok) { info = r; mt.textContent = r.translation; } else mt.textContent = '';
      }).catch(() => { mt.textContent = ''; });
      sv.onclick = async () => {
        if (!info) return;
        const key = ytsVocabKey(tx.lang, k.word);
        const o = (await chrome.storage.local.get('vocab')).vocab || {};
        if (o[key]) { delete o[key]; sv.textContent = '☆'; }
        else {
          const cue = tx.cues[k.ci] || [0, 0, ''];
          o[key] = {
            key, word: k.word, lang: tx.lang, tl, translation: info.translation, translit: info.translit || '',
            pos: (info.dict && info.dict[0] && info.dict[0].pos) || '', alt: (info.dict || []).flatMap((d) => d.terms.slice(0, 3)).slice(0, 6),
            context: cue[2], contextTr: '', vid, title: tx.title || '', time: Math.floor(k.t), added: Date.now(), box: 0, due: Date.now(), reps: 0, lapses: 0,
          };
          sv.textContent = '★';
        }
        await chrome.storage.local.set({ vocab: o });
      };
    }
  }

  /* ------------------------------ تولید سوال ------------------------------ */
  async function runQuizGen() {
    if (!(await need())) return;
    const types = [...document.querySelectorAll('.qt:checked')].map((x) => x.value);
    if (!types.length) { warnBox('#qWarn', ['حداقل یک نوع سوال را انتخاب کنید.'], true); return; }
    abort = new AbortController();
    const ui = progressUI('q');
    ui.show(); warnBox('#qWarn', []);
    $('#qGo').hidden = true; $('#qStop').hidden = false;
    try {
      const r = await aiQuiz({
        cues: tx.cues, lang: tx.lang, cfg, n: Math.max(3, Math.min(40, +$('#qN').value || 10)),
        difficulty: $('#qDiff').value, types, level: $('#qLevel').value, verify: $('#qVerify').checked, signal: abort.signal, onProgress: ui.set,
      });
      const seen = new Set(data.questions.map((q) => aiNorm(q.evidence)));
      const fresh = r.questions.filter((q) => !seen.has(aiNorm(q.evidence)));
      data.questions = data.questions.concat(fresh);
      data.quizMeta = { provider: cfg.provider, model: AI_WEB_SITES[cfg.provider] ? `${AI_WEB_SITES[cfg.provider].name} (نشست وب)` : ((cfg[cfg.provider] || {}).model || cfg.provider), at: Date.now() };
      await saveData(); renderBank();
      warnBox('#qWarn', [`${fresh.length} سوال جدید به بانک اضافه شد.`].concat(r.warns));
      $('#qWarn').className = 'warn';
    } catch (e) {
      warnBox('#qWarn', [e.name === 'AbortError' ? 'متوقف شد.' : 'خطا: ' + e.message], e.name !== 'AbortError');
    } finally { ui.hide(); $('#qGo').hidden = false; $('#qStop').hidden = true; }
  }
  $('#qGo').onclick = runQuizGen;
  $('#qStop').onclick = () => abort && abort.abort();
  $('#quizMd').onclick = () => downloadFile(`${fileSafe(currentTitle())}-questions.md`, questionsMarkdown(), 'text/markdown;charset=utf-8');
  $('#quizJson').onclick = () => downloadFile(`${fileSafe(currentTitle())}-questions.json`, JSON.stringify(quizExportObject(), null, 2), 'application/json;charset=utf-8');
  $('#quizCsv').onclick = () => downloadFile(`${fileSafe(currentTitle())}-questions.csv`, quizCsv(), 'text/csv;charset=utf-8');
  $('#qClear').onclick = async () => { if (confirm('بانک سوال این ویدیو پاک شود؟')) { data.questions = []; await saveData(); renderBank(); } };

  function renderBank() {
    const c = { easy: 0, medium: 0, hard: 0 };
    data.questions.forEach((q) => c[q.difficulty]++);
    $('#bankInfo').textContent = data.questions.length ? `(${data.questions.length} سوال: ${c.easy} آسان، ${c.medium} متوسط، ${c.hard} سخت)` : '(بانک سوال خالی است)';
    ['quizMd', 'quizJson', 'quizCsv'].forEach((id) => { const button = $('#' + id); if (button) button.disabled = !data.questions.length; });
    const last = (data.history || []).slice(-5).reverse();
    $('#hist').textContent = last.length ? 'آخرین آزمون‌ها: ' + last.map((x) => `${x.score}/${x.total} (${x.mode})`).join(' — ') : '';
  }

  /* -------------------------------- آزمون -------------------------------- */
  const dNames = { easy: 'آسان', medium: 'متوسط', hard: 'سخت' };
  const tNames = { mcq: 'چهارگزینه‌ای', tf: 'درست/غلط', cloze: 'جای‌خالی', short: 'پاسخ کوتاه' };
  let qz = null;

  $('#qStart').onclick = () => {
    const mode = $('#qMode').value;
    let pool = data.questions.slice();
    if (['easy', 'medium', 'hard'].includes(mode)) pool = pool.filter((q) => q.difficulty === mode);
    if (!pool.length) { warnBox('#qWarn', ['برای این حالت سوالی در بانک نیست؛ ابتدا سوال بسازید.'], true); return; }
    shuffle(pool);
    qz = { mode, pool, i: 0, score: 0, level: 1, streak: 0, used: new Set(), wrong: [], total: Math.min(pool.length, 10), cur: null };
    $('#qzEnd').hidden = true; $('#qzArea').hidden = false;
    nextQ();
  };

  function pickNext() {
    if (qz.mode !== 'adaptive') return qz.pool[qz.i];
    const order = [['easy', 'medium', 'hard'][qz.level], 'medium', 'easy', 'hard'];
    for (const d of order) { const q = qz.pool.find((x) => !qz.used.has(x.id) && x.difficulty === d); if (q) return q; }
    return null;
  }

  async function nextQ() {
    if (qz.i >= qz.total) return endQuiz();
    const q = pickNext();
    if (!q) return endQuiz();
    qz.used.add(q.id); qz.cur = q;
    $('#qzBar').style.width = (qz.i / qz.total) * 100 + '%';
    $('#qzFeed').hidden = true; $('#qzNext').hidden = true;
    const card = $('#qzCard'); card.textContent = '';
    const bd = h('div', 'badges');
    bd.append(h('span', 'badge ' + q.difficulty, dNames[q.difficulty]), h('span', 'badge', tNames[q.type]), h('span', 'badge', `${qz.i + 1} از ${qz.total}`));
    card.appendChild(bd);
    card.appendChild(h('div', 'qq', q.q));
    const qtr = withTr(card, q.q);
    const body = h('div', 'opts'); card.appendChild(body);
    const done = (ok, given) => finish(q, ok, given);

    if (q.type === 'mcq') {
      const order = shuffle(q.options.map((t, i) => ({ t, i })));
      order.forEach((o) => {
        const b = h('button', null, o.t); b.dir = 'ltr';
        b.onclick = () => {
          body.querySelectorAll('button').forEach((x) => (x.disabled = true));
          const ok = o.i === q.answer;
          b.classList.add(ok ? 'ok' : 'no');
          if (!ok) order.forEach((oo, k) => { if (oo.i === q.answer) body.children[k].classList.add('ok'); });
          done(ok, o.t);
        };
        body.appendChild(b);
        if (showTr) trLazy(o.t).then((t) => { if (t) { b.append(document.createElement('br'), h('small', 'trl', t)); } });
      });
    } else if (q.type === 'tf') {
      [['درست (True)', true], ['غلط (False)', false]].forEach(([label, val]) => {
        const b = h('button', null, label);
        b.onclick = () => { body.querySelectorAll('button').forEach((x) => (x.disabled = true)); const ok = val === q.answer; b.classList.add(ok ? 'ok' : 'no'); if (!ok) body.children[q.answer ? 0 : 1].classList.add('ok'); done(ok, label); };
        body.appendChild(b);
      });
    } else if (q.type === 'cloze') {
      const inp = h('input'); inp.type = 'text'; inp.placeholder = 'کلمه جا‌افتاده…'; inp.autocomplete = 'off';
      const go = h('button', 'btn', 'بررسی');
      const submit = () => { if (inp.disabled) return; inp.disabled = true; go.disabled = true; const a = aiNorm(inp.value); const ok = !!a && (a === aiNorm(q.answer) || aiNorm(q.answer).split(' ').join('') === a.split(' ').join('')); inp.style.borderColor = ok ? '#1e8e3e' : '#d93025'; done(ok, inp.value); };
      go.onclick = submit; inp.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
      body.style.display = 'block'; body.append(inp, go); setTimeout(() => inp.focus(), 50);
    } else {
      const ta = h('textarea'); ta.rows = 2; ta.placeholder = 'پاسخ خود را بنویسید…';
      const show = h('button', 'btn', 'نمایش پاسخ');
      body.style.display = 'block'; body.append(ta, show);
      show.onclick = () => {
        show.hidden = true; ta.disabled = true;
        const row = h('div', 'row');
        const y = h('button', 'btn good', 'درست بود'), n = h('button', 'btn bad', 'اشتباه بود');
        const r = () => { y.disabled = n.disabled = true; };
        y.onclick = () => { r(); done(true, ta.value); }; n.onclick = () => { r(); done(false, ta.value); };
        row.append(y, n); body.appendChild(row);
        showFeedback(q, null, ta.value);
      };
    }
    if (showTr) fillAllTr(card);
  }

  function showFeedback(q, ok, given) {
    const f = $('#qzFeed');
    f.hidden = false; f.className = 'feed' + (ok === true ? ' ok' : ok === false ? ' no' : '');
    f.textContent = '';
    if (ok !== null) f.append(h('b', null, ok ? '✓ درست' : '✗ نادرست'));
    const ans = q.type === 'mcq' ? q.options[q.answer] : q.type === 'tf' ? (q.answer ? 'True' : 'False') : q.answer;
    if (ok !== true || q.type === 'short') { const d = h('div', 'en'); d.append('پاسخ درست: ', h('b', null, ans)); f.appendChild(d); withTr(f, String(ans)); }
    if (q.explanation) { f.appendChild(h('div', 'en', q.explanation)); withTr(f, q.explanation); }
    f.appendChild(h('div', 'ev', '“' + q.evidence + '”'));
    const a = h('a', null, `▶ شنیدن این بخش در ویدیو (${fmt(q.t)})`); a.href = sourceLink(q.t - 2); a.target = 'ytvid';
    f.appendChild(a);
    if (!q.exact) f.appendChild(h('div', 'meta2', 'توجه: شاهد با اندکی تفاوت (خطای تشخیص گفتار) در زیرنویس پیدا شد.'));
    if (showTr) fillAllTr(f);
  }

  function finish(q, ok) {
    showFeedback(q, q.type === 'short' ? null : ok, '');
    if (q.type === 'short') { showFeedback(q, ok, ''); }
    if (ok) { qz.score++; qz.streak++; } else { qz.streak = 0; qz.wrong.push(q); }
    if (qz.mode === 'adaptive') { if (ok && qz.streak >= 2) { qz.level = Math.min(2, qz.level + 1); qz.streak = 0; } else if (!ok) qz.level = Math.max(0, qz.level - 1); }
    qz.i++;
    $('#qzNext').hidden = false;
    $('#qzNext').textContent = qz.i >= qz.total ? 'پایان و نتیجه' : 'بعدی';
  }
  $('#qzNext').onclick = nextQ;

  async function endQuiz() {
    $('#qzArea').hidden = true;
    const end = $('#qzEnd'); end.hidden = false; end.textContent = '';
    end.append(h('h2', null, `نتیجه: ${qz.score} از ${qz.total}`));
    const pct = Math.round((qz.score / qz.total) * 100);
    end.append(h('p', null, pct >= 80 ? 'عالی! تسلط خوبی روی محتوای ویدیو دارید.' : pct >= 50 ? 'خوب است؛ بخش‌های اشتباه را در ویدیو دوباره گوش دهید.' : 'پیشنهاد: ویدیو را دوباره ببینید (با توقف خودکار جمله‌ها) و آزمون را تکرار کنید.'));
    if (qz.wrong.length) {
      end.append(h('h3', null, 'سوال‌های اشتباه'));
      for (const q of qz.wrong) {
        const d = h('div', 'feed no'); d.style.textAlign = 'left'; d.dir = 'ltr';
        d.append(h('b', null, q.q), h('div', 'ev', '“' + q.evidence + '”'));
        const a = h('a', null, `▶ ${fmt(q.t)}`); a.href = sourceLink(q.t - 2); a.target = 'ytvid'; d.appendChild(a);
        end.appendChild(d);
      }
    }
    const b = h('button', 'btn', 'آزمون دوباره'); b.onclick = () => $('#qStart').click(); end.appendChild(b);
    data.history = (data.history || []).concat([{ at: Date.now(), score: qz.score, total: qz.total, mode: qz.mode }]).slice(-30);
    await saveData(); renderBank();
  }

  /* ------------------------------- رونوشت ------------------------------- */
  function renderTx(q) {
    const box = $('#txList'); box.textContent = '';
    const nq = q.trim().toLowerCase();
    let n = 0;
    for (const c of tx.cues) {
      if (nq && !c[2].toLowerCase().includes(nq)) continue;
      if (++n > 800) { box.appendChild(h('div', 'note', 'نمایش ۸۰۰ مورد اول؛ جستجو را دقیق‌تر کنید.')); break; }
      const row = h('div', 'tl');
      const a = h('a', null, fmt(c[0])); a.href = sourceLink(c[0]); a.target = 'ytvid';
      const t = h('div');
      if (nq) { const i = c[2].toLowerCase().indexOf(nq); t.append(c[2].slice(0, i), h('mark', null, c[2].slice(i, i + nq.length)), c[2].slice(i + nq.length)); } else t.textContent = c[2];
      row.append(a, t); box.appendChild(row);
    }
  }
  $('#txQ').oninput = (e) => tx && renderTx(e.target.value);

  init();
})();
