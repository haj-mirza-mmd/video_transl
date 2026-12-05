// Content script (isolated world) — منطق اصلی: دریافت زیرنویس، ترجمه، نمایش، لغت‌یاب و ذخیره لغات.
(() => {
  'use strict';
  if (window.__ytsubCS) return;
  window.__ytsubCS = true;

  const $ = (s, r = document) => r.querySelector(s);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const bg = (msg) => {
    try { return chrome.runtime.sendMessage(msg).catch(() => null); } catch (e) { return Promise.resolve(null); }
  };

  const S = {
    s: Object.assign({}, YTS_DEFAULTS),
    vid: null, title: '', tracks: [],
    cues: [], tr: [], chunks: [], lang: 'auto', asr: false, sig: '', sourceSig: '', sourceContentSig: '',
    pumping: 0, idx: -2, pausedIdx: -1, ver: 0, rendered: '',
    vocab: {}, live: false, liveTr: new Map(), liveText: '', ccForced: false,
    pop: null, popPausedVideo: false, cur: null, video: null, sourceUrl: '', liveLast: '', liveSaveAt: 0,
    aiCfgSignature: 'unloaded', aiStatus: '', lastTranslateError: '',
    aiPrebufferReady: false, aiPrebufferInitialized: false, aiPrebufferPaused: false, aiPrebufferPositionLocked: false,
    aiBufferPaused: false, aiBufferPausedIndex: -1, aiResumeIntent: false, aiExpectedPauseEvents: 0,
    aiPrebufferSeekPending: false, aiPrebufferSeekTarget: null, aiPrebufferSeekStartedAt: 0,
    aiBufferSeekPending: false, aiBufferSeekTarget: null, aiBufferSeekStartedAt: 0, aiAbortController: null,
    lastProgressAt: 0, lastLivePollAt: 0,
    aiPlan: { provider: 'gemini', maxDocumentChars: 22000, concurrency: 1, mode: 'whole-document' }, subtitleDocument: null, translatedSrt: '',
  };

  const isYtPage = () => /(^|\.)youtube(?:-nocookie)?\.com$/i.test(location.hostname) && (location.pathname === '/watch' || /^\/(embed|shorts)\//.test(location.pathname));
  const youtubeVideoId = () => location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : (location.pathname.match(/^\/(?:embed|shorts)\/([^/?]+)/) || [])[1] || null;
  const getVideo = () => {
    const yt = $('#movie_player video.html5-main-video');
    if (yt) return yt;
    if (S.video && S.video.isConnected) return S.video;
    const all = [...document.querySelectorAll('video')];
    return all.find((v) => !v.paused && !v.ended && v.readyState >= 2) || all.find((v) => v.readyState >= 1) || all[0] || null;
  };
  const getPlayer = () => {
    const yt = document.getElementById('movie_player');
    if (yt) return yt;
    const v = getVideo();
    if (!v) return null;
    return v.closest('.video, .video-player, .video-wrapper, .video-container, .video-js, .plyr, .jwplayer, [data-testid*=player]') || v.parentElement || v;
  };
  function mediaHash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
  function aiConfigSignature(cfg) {
    const p = cfg && cfg.provider || 'unset';
    const model = cfg && cfg[p] && cfg[p].model || '';
    const base = cfg && cfg[p] && cfg[p].base || '';
    const keyFingerprint = mediaHash(String(cfg && cfg[p] && cfg[p].key || ''));
    return mediaHash([p, model, base, keyFingerprint].join('|'));
  }
  function translationSettingsSignature(settings) {
    const keys = ['tl', 'srcLang', 'translationEngine', 'translationQuality', 'aiLiveMode', 'translationDomain', 'translationCollection', 'translationCourse', 'translationPeriod', 'translationFocus', 'translationGlossary'];
    return mediaHash(keys.map((k) => `${k}:${settings[k] || ''}`).join('|'));
  }
  function translationProfile() {
    const host = location.hostname.replace(/^www\./, '');
    let refHost = '';
    try { refHost = new URL(document.referrer).hostname.replace(/^www\./, ''); } catch (_) {}
    let sourceHost = '';
    try { sourceHost = new URL(S.sourceUrl || '').hostname.replace(/^www\./, ''); } catch (_) {}
    const mitHosts = [host, refHost, sourceHost];
    const isMit = mitHosts.some((h) => /(^|\.)ocw\.mit\.edu$|(^|\.)openlearninglibrary\.mit\.edu$/.test(h));
    const title = document.querySelector('meta[property="og:title"]')?.content || document.title || '';
    const description = document.querySelector('meta[name="description"]')?.content || '';
    return {
      domain: S.s.translationDomain && S.s.translationDomain !== 'auto'
        ? S.s.translationDomain
        : (isMit ? 'general-academic' : `Academic or media content on ${host}`),
      collection: S.s.translationCollection || (isMit ? 'MIT OpenCourseWare' : host),
      course: S.s.translationCourse || title.slice(0, 180),
      period: S.s.translationPeriod || '',
      focus: S.s.translationFocus || (isMit ? 'MIT university course lecture; preserve technical terminology, mathematical notation, definitions, and argument structure.' : description.slice(0, 500)),
      glossary: S.s.translationGlossary || '',
      termIndex: S.subtitleDocument && S.subtitleDocument.termIndex || '',
    };
  }
  function genericMediaId(v) {
    if (!v) return null;
    const list = [...document.querySelectorAll('video')];
    const index = Math.max(0, list.indexOf(v));
    return 'media-' + mediaHash(location.href + '|' + index + '|' + (v.currentSrc || v.src || ''));
  }
  const curVid = () => isYtPage() ? youtubeVideoId() : genericMediaId(getVideo());
  const sameLang = () => String(S.lang).split('-')[0] === String(S.s.tl).split('-')[0];
  const isRtl = (l) => YTS_RTL.has(String(l).split('-')[0]) || YTS_RTL.has(l);

  /* ------------------------- تنظیمات و ذخیره‌سازی ------------------------- */
  async function loadAll() {
    try {
      S.s = Object.assign({}, YTS_DEFAULTS, await chrome.storage.sync.get(YTS_DEFAULTS));
      const local = await chrome.storage.local.get(['vocab', 'ai_cfg']);
      S.vocab = local.vocab || {};
      S.aiCfgSignature = aiConfigSignature(local.ai_cfg || {});
      if (typeof aiSubtitleTranslationPlan === 'function') S.aiPlan = aiSubtitleTranslationPlan(local.ai_cfg || {});
    } catch (e) {}
    applySettings();
  }
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'sync') {
      const oldTranslationSignature = translationSettingsSignature(S.s);
      const wasEnabled = S.s.enabled;
      for (const k in ch) S.s[k] = ch[k].newValue;
      applySettings();
      if (oldTranslationSignature !== translationSettingsSignature(S.s)) retranslate();
      else if (ch.enabled && !wasEnabled && S.s.enabled && S.cues.length) retranslate();
      else if (ch.enabled && wasEnabled && !S.s.enabled && (S.aiPrebufferPaused || S.aiBufferPaused || S.aiPrebufferSeekPending || S.aiBufferSeekPending)) {
        // If the extension itself stopped a previously-playing video for its
        // translation gate, disabling the feature releases that gate. Preserve
        // an explicit user pause.
        const v = getVideo();
        S.aiPrebufferReady = true;
        S.aiPrebufferInitialized = false;
        S.aiPrebufferPaused = false;
        S.aiBufferPaused = false;
        S.aiBufferPausedIndex = -1;
        S.aiPrebufferSeekPending = false;
        S.aiPrebufferSeekTarget = null;
        S.aiBufferSeekPending = false;
        S.aiBufferSeekTarget = null;
        S.aiBufferSeekStartedAt = 0;
        if (v && S.aiResumeIntent) {
          try { const play = v.play(); if (play && play.catch) play.catch(() => {}); } catch (_) {}
        }
        S.aiResumeIntent = false;
      }
    } else if (area === 'local') {
      if (ch.vocab) {
        S.vocab = ch.vocab.newValue || {};
        S.ver++;
        if (S.pop) refreshPopSaveState();
      }
      if (ch.ai_cfg) {
        const next = aiConfigSignature(ch.ai_cfg.newValue || {});
        if (next !== S.aiCfgSignature) {
          S.aiCfgSignature = next;
          if (typeof aiSubtitleTranslationPlan === 'function') S.aiPlan = aiSubtitleTranslationPlan(ch.ai_cfg.newValue || {});
          if (S.s.translationEngine === 'ai' && S.cues.length) retranslate();
        }
      }
    }
  });

  function applySettings() {
    const r = document.documentElement;
    r.style.setProperty('--ytsub-fs', S.s.fontSize + 'px');
    r.style.setProperty('--ytsub-trfs', S.s.trSize + 'px');
    r.style.setProperty('--ytsub-bg', String(S.s.bgOpacity));
    r.style.setProperty('--ytsub-bottom', S.s.bottom + 'px');
    updateActiveClass();
    const b = document.getElementById('ytsub-btn');
    if (b) b.classList.toggle('ytsub-off', !S.s.enabled);
    S.ver++;
  }
  function updateActiveClass() {
    const on = S.s.enabled && (S.cues.length > 0 || S.live) && !!getVideo();
    document.documentElement.classList.toggle('ytsub-active', on);
  }

  /* ------------------------------ UI کمکی ------------------------------ */
  function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  let toastT, saveT = null;
  let transcriptWriteQueue = Promise.resolve();
  function toast(msg) {
    const p = getPlayer();
    if (!p) return;
    let t = document.getElementById('ytsub-toast');
    if (!t) { t = h('div'); t.id = 'ytsub-toast'; p.appendChild(t); }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove('show'), 2200);
  }

  function ensureOverlay() {
    const p = getPlayer();
    if (!p) return null;
    if (!isYtPage() && getComputedStyle(p).position === 'static') p.style.position = 'relative';
    let ov = document.getElementById('ytsub-ov');
    if (ov && ov.parentElement === p) return ov;
    if (ov) ov.remove();
    ov = h('div');
    ov.id = 'ytsub-ov';
    const box = h('div', 'ytsub-box');
    box.append(h('div', 'ytsub-o'), h('div', 'ytsub-t'));
    ov.appendChild(box);
    // جلوگیری از رسیدن کلیک به پلیر (pause / fullscreen)
    ['mousedown', 'mouseup', 'click', 'dblclick', 'pointerdown', 'contextmenu'].forEach((ev) =>
      ov.addEventListener(ev, (e) => e.stopPropagation())
    );
    ov.addEventListener('click', onOverlayClick);
    ov.addEventListener('mouseup', onOverlayMouseUp);
    p.appendChild(ov);
    return ov;
  }

  function ensureButton() {
    const yt = isYtPage();
    const rc = $('.ytp-right-controls') || (!yt ? getPlayer() : null);
    if (!rc) return;
    let b = document.getElementById('ytsub-btn');
    if (b && b.parentElement === rc) return;
    if (b) b.remove();
    b = h('button', yt ? 'ytp-button' : 'ytsub-floating');
    b.id = 'ytsub-btn';
    b.title = 'مترجم زیرنویس (روشن/خاموش)  —  کلیدها: A قبلی، D بعدی، R تکرار، Q توقف خودکار، V حالت نمایش';
    b.classList.toggle('ytsub-off', !S.s.enabled);
    b.appendChild(h('span', null, '文A'));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      try { chrome.storage.sync.set({ enabled: !S.s.enabled }); } catch (err) {}
    });
    if (!yt) { b.style.position = 'absolute'; b.style.top = '10px'; b.style.right = '10px'; b.style.zIndex = '90'; }
    rc.prepend(b);
  }

  function ensureAiButton() {
    const yt = isYtPage();
    const rc = $('.ytp-right-controls') || (!yt ? getPlayer() : null);
    if (!rc) return;
    let b = document.getElementById('ytsub-ai');
    if (b && b.parentElement === rc) return;
    if (b) b.remove();
    b = h('button', yt ? 'ytp-button' : 'ytsub-floating ytsub-floating-ai');
    b.id = 'ytsub-ai';
    b.title = 'استودیوی هوش مصنوعی: خلاصه و آزمون از زیرنویس این ویدیو';
    b.appendChild(h('span', null, '🧠'));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!S.cues.length) { toast('هنوز زیرنویس بارگذاری نشده است'); return; }
      saveTranscript().then(() => bg({ type: 'openStudy', vid: S.vid }));
    });
    if (!yt) { b.style.position = 'absolute'; b.style.top = '10px'; b.style.right = '58px'; b.style.zIndex = '90'; }
    rc.prepend(b);
  }

  function downloadTextFile(filename, content, mime) {
    const blob = new Blob(['\uFEFF', String(content || '')], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function buildSrtFromDocument(translated, translations = S.tr) {
    const doc = S.subtitleDocument;
    if (!doc || !Array.isArray(doc.cues)) return '';
    return doc.cues.map((row, i) => {
      const text = translated ? String(translations[i] || '') : row.text;
      return `${row.id}\n${srtTimestamp(row.startMs / 1000)} --> ${srtTimestamp(row.endMs / 1000)}\n${text}`;
    }).join('\n\n');
  }

  function ensureExportButton() {
    const yt = isYtPage();
    const rc = $('.ytp-right-controls') || (!yt ? getPlayer() : null);
    if (!rc) return;
    let b = document.getElementById('ytsub-export');
    if (!b || b.parentElement !== rc) {
      if (b) b.remove();
      b = h('button', yt ? 'ytp-button' : 'ytsub-floating ytsub-floating-export');
      b.id = 'ytsub-export';
      b.appendChild(h('span', null, '⇩'));
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!S.subtitleDocument || !S.cues.length) { toast('ابتدا زیرنویس کامل ویدیو را بارگذاری کنید'); return; }
        const base = (S.title || document.title || 'video-subtitles').replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/-+/g, '-').slice(0, 70) || 'video-subtitles';
        downloadTextFile(`${base}-source.srt`, buildSrtFromDocument(false), 'application/x-subrip;charset=utf-8');
        const complete = S.tr.length === S.cues.length && S.tr.every((x) => typeof x === 'string' && x.trim());
        if (complete) {
          downloadTextFile(`${base}-${S.s.tl}-translated.srt`, buildSrtFromDocument(true), 'application/x-subrip;charset=utf-8');
          toast('فایل زیرنویس اصلی و ترجمه‌شده دانلود شد');
        } else {
          toast('فایل کامل زیرنویس اصلی دانلود شد؛ ترجمه هنوز کامل نشده است');
        }
      });
      if (!yt) { b.style.position = 'absolute'; b.style.top = '10px'; b.style.right = '106px'; b.style.zIndex = '90'; }
      rc.prepend(b);
    }
    b.disabled = !S.cues.length;
    b.title = S.tr.length === S.cues.length && S.tr.every((x) => typeof x === 'string' && x.trim())
      ? 'دانلود فایل کامل زیرنویس اصلی و ترجمه‌شده (SRT)'
      : 'دانلود فایل کامل زیرنویس اصلی (SRT)؛ پس از پایان ترجمه فایل ترجمه‌شده نیز فعال می‌شود';
  }

  /* --------------------------- دریافت زیرنویس --------------------------- */
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'YTSUB_PAGE') return;
    const d = e.data;
    if (d.type === 'timedtext' || d.type === 'track') onTimedText(d.url, d.text);
    else if (d.type === 'info') onInfo(d.info || {});
  });

  function onInfo(info) {
    if (info.videoId && info.videoId !== S.vid) return;
    S.tracks = info.tracks || [];
    if (info.title) S.title = info.title;
  }

  function onTimedText(url, text) {
    syncVid();
    let u;
    try { u = new URL(url, location.href); } catch (e) { return; }
    if (u.searchParams.get('tlang')) return; // ترجمه خودکار خود یوتیوب را نادیده بگیر
    const v = u.searchParams.get('v');
    if (v && S.vid && v !== S.vid) return;
    const kind = u.searchParams.get('kind') || '';
    const asr = kind === 'asr';
    const lang = (u.searchParams.get('lang') || 'auto').replace('_', '-');
    const cues = ytsParseCaptions(text, asr);
    if (cues.length < 1) return;
    const sig = `${lang}|${kind}|${cues.length}|${cues[0].start}`;
    const contentSig = cueContentFingerprint(cues);
    if (sig === S.sourceSig && contentSig === S.sourceContentSig) return;
    setCues(cues, lang, asr, sig);
  }

  function cueContentFingerprint(cues) {
    return window.YTS_LIVE_SYNC
      ? window.YTS_LIVE_SYNC.fingerprint(cues)
      : mediaHash((cues || []).map((cue) => `${Math.round(Number(cue.start || 0) * 1000)}|${Math.round(Number(cue.end || 0) * 1000)}|${String(cue.text || '').normalize('NFC').trim()}`).join('\n'));
  }

  function abortAiJob() {
    const controller = S.aiAbortController;
    S.aiAbortController = null;
    if (controller && !controller.signal.aborted) { try { controller.abort(); } catch (_) {} }
  }

  function resetAiPlaybackGate() {
    S.aiPrebufferReady = false;
    S.aiPrebufferInitialized = false;
    S.aiPrebufferPaused = false;
    S.aiPrebufferPositionLocked = false;
    S.aiBufferPaused = false;
    S.aiBufferPausedIndex = -1;
    S.aiResumeIntent = false;
    S.aiExpectedPauseEvents = 0;
    S.aiPrebufferSeekPending = false;
    S.aiPrebufferSeekTarget = null;
    S.aiPrebufferSeekStartedAt = 0;
    S.aiBufferSeekPending = false;
    S.aiBufferSeekTarget = null;
    S.aiBufferSeekStartedAt = 0;
  }

  function setCues(cues, lang, asr, sig) {
    abortAiJob();
    clearTimeout(saveT); saveT = null;
    const sourceSig = String(sig || '');
    const fullSig = `${sourceSig}|content:${cueContentFingerprint(cues)}`;
    S.cues = cues; S.lang = S.s.srcLang === 'en' ? 'en' : lang; S.asr = asr;
    S.sourceSig = sourceSig;
    S.sourceContentSig = cueContentFingerprint(cues);
    S.sig = fullSig;
    S.prog = null; S.doneAt = 0; S.stripSig = '';
    resetAiPlaybackGate();
    S.tr = new Array(cues.length).fill(null);
    S.subtitleDocument = buildSubtitleDocument(cues, S.lang, asr, fullSig);
    S.translatedSrt = '';
    S.live = false; S.idx = -2; S.pausedIdx = -1; S.rendered = '';
    buildChunks();
    updateActiveClass();
    const myVid = S.vid, mySig = S.sig;
    const mySettings = translationSettingsSignature(S.s) + '|' + S.aiCfgSignature;
    loadCache(mySig).then(() => {
      // A slow storage read from a previous video/track/settings must not initialize
      // or start the queue for a newer media session.
      if (S.vid !== myVid || S.sig !== mySig || mySettings !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
      prepareAiLiveBuffer();
      pump();
    });
    saveTranscript();
    setTimeout(saveTranscript, 4000);
    toast(`زیرنویس بارگذاری شد (${cues.length} جمله) — برای ترجمه لغت روی آن کلیک کنید`);
  }

  // Snapshot کامل زیرنویس: شناسه و تایم‌کدها قبل از ترجمه ثابت می‌شوند.
  // این سند محلی معادل فایل SRT/JSON منبع است؛ مدل فقط برش‌های آن را می‌گیرد.
  function srtTimestamp(seconds) {
    const ms = Math.max(0, Math.round(Number(seconds || 0) * 1000));
    const hh = Math.floor(ms / 3600000), mm = Math.floor((ms % 3600000) / 60000);
    const ss = Math.floor((ms % 60000) / 1000), mmm = ms % 1000;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')},${String(mmm).padStart(3, '0')}`;
  }
  function buildSubtitleDocument(cues, lang, asr, signature) {
    const rows = (cues || []).map((cue, index) => ({
      id: index + 1,
      startMs: Math.max(0, Math.round(Number(cue.start || 0) * 1000)),
      endMs: Math.max(Math.round(Number(cue.start || 0) * 1000) + 1, Math.round(Number(cue.end || 0) * 1000)),
      text: String(cue.text || '').trim(),
    }));
    const srt = rows.map((row) => `${row.id}\n${srtTimestamp(row.startMs / 1000)} --> ${srtTimestamp(row.endMs / 1000)}\n${row.text}`).join('\n\n');
    return {
      schema: 'ytsub.subtitle-document.v1', mediaId: S.vid, title: S.title || document.title,
      sourceUrl: S.sourceUrl || location.href, sourceLanguage: lang || 'auto', asr: !!asr,
      signature: signature || '', cueCount: rows.length, createdAt: Date.now(), cues: rows, sourceSrt: srt,
      termIndex: typeof aiBuildSubtitleTermIndex === 'function' ? aiBuildSubtitleTermIndex(cues) : '',
    };
  }

  // رونوشت کامل و نسخه ساخت‌یافته زیرنویس برای استودیوی هوش مصنوعی ذخیره می‌شود.
  // Writes are serialized: two rapidly selected subtitle tracks for the same video
  // must never race and leave the older source document as the final stored value.
  function saveTranscript() {
    const vid = S.vid, sig = S.sig;
    if (!vid || !S.cues.length) return Promise.resolve();
    const cues = S.cues.map((c) => [Math.round(c.start * 10) / 10, Math.round(c.end * 10) / 10, c.text]);
    const subtitleDoc = S.subtitleDocument || buildSubtitleDocument(S.cues, S.lang, S.asr, sig);
    const title = (S.title || document.title.replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '')).slice(0, 150);
    const url = S.sourceUrl || location.href;
    const transcriptRecord = { vid, title, url, platform: location.hostname, lang: S.lang, asr: S.asr, at: Date.now(), cues };
    const write = async () => {
      try {
        // Drop stale queued writes before they touch storage.
        if (S.vid !== vid || S.sig !== sig) return;
        await chrome.storage.local.set({
          ['tx:' + vid]: transcriptRecord,
          ['subtitleDoc:' + vid]: subtitleDoc,
        });
        // Index mutation is also guarded: an old save cannot reorder a newer
        // session's transcript index after the user changes media.
        if (S.vid !== vid || S.sig !== sig) return;
        const o = await chrome.storage.local.get('tx_index');
        if (S.vid !== vid || S.sig !== sig) return;
        let idx = (o.tx_index || []).filter((x) => x !== vid);
        idx.push(vid);
        while (idx.length > 40) { const oldVid = idx.shift(); await chrome.storage.local.remove(['tx:' + oldVid, 'subtitleDoc:' + oldVid]); }
        if (S.vid !== vid || S.sig !== sig) return;
        await chrome.storage.local.set({ tx_index: idx });
      } catch (e) {}
    };
    const job = transcriptWriteQueue.then(write, write);
    transcriptWriteQueue = job.catch(() => undefined);
    return job;
  }

  function resetVideo(v) {
    abortAiJob();
    clearTimeout(saveT); saveT = null;
    S.vid = v; S.cues = []; S.tr = []; S.chunks = []; S.sig = ''; S.sourceSig = ''; S.sourceContentSig = ''; S.live = false; S.subtitleDocument = null; S.translatedSrt = '';
    resetAiPlaybackGate();
    S.tracks = []; S.title = ''; S.idx = -2; S.rendered = ''; S.ccForced = false;
    S.liveTr.clear(); S.liveText = ''; S.liveLast = ''; S.liveSaveAt = 0;
    S.sourceUrl = location.href;
    // For an embedded MIT lecture, retain the parent course URL as study context when the browser exposes it.
    try {
      const parentUrl = new URL(document.referrer);
      if (/(^|\.)ocw\.mit\.edu$|(^|\.)openlearninglibrary\.mit\.edu$/i.test(parentUrl.hostname)) S.sourceUrl = parentUrl.href;
    } catch (_) {}
    closePop(false);
    updateActiveClass();
    if (v) { if (isYtPage()) bootstrap(v); else bootstrapGeneric(S.video); }
  }
  function syncVid() {
    const active = getVideo();
    if (active && active !== S.video) {
      S.video = active;
      startFrameSync(active);
    }
    const v = curVid();
    if (v !== S.vid) resetVideo(v);
  }

  // WebVTT/SRT parsing shared by ordinary HTML5 tracks and MIT Open edX transcript endpoints.
  function parseCaptionTime(value) {
    const z = String(value || '').trim().replace(',', '.');
    const p = z.split(':').map(Number);
    if (!p.length || p.some((n) => !Number.isFinite(n))) return NaN;
    return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : p[0];
  }
  function cleanCaptionText(text) {
    return String(text || '').replace(/<\/?(?:c|v|lang|ruby|rt|b|i|u|font)[^>]*>/gi, '').replace(/<[^>]+>/g, '').replace(/\{\\an\d+\}/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
  }
  function parseCaptionText(raw) {
    const text = String(raw || '').replace(/^\uFEFF/, '').trim();
    if (!text) return [];
    if (/^[\[{]/.test(text)) {
      try { const parsed = JSON.parse(text); const result = parseCaptionObject(parsed); if (result.length) return result; } catch (_) {}
    }
    const blocks = text.replace(/\r/g, '').split(/\n\s*\n/);
    const cues = [];
    for (const block of blocks) {
      const lines = block.split('\n').map((x) => x.trim()).filter(Boolean);
      const ti = lines.findIndex((x) => /(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s*-->/.test(x));
      if (ti < 0) continue;
      const m = lines[ti].match(/((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})/);
      if (!m) continue;
      const start = parseCaptionTime(m[1]), end = parseCaptionTime(m[2]);
      const value = cleanCaptionText(lines.slice(ti + 1).join(' '));
      if (Number.isFinite(start) && Number.isFinite(end) && end > start && value) cues.push({ start, end, text: value });
    }
    return cues;
  }
  function parseCaptionObject(value) {
    const out = [];
    const seen = new Set();
    const walk = (node, depth) => {
      if (!node || depth > 7) return;
      if (Array.isArray(node)) { for (const x of node) walk(x, depth + 1); return; }
      if (typeof node !== 'object') return;
      const text = node.text ?? node.caption ?? node.content ?? node.transcript ?? node.value;
      let start = node.start ?? node.startTime ?? node.start_time ?? node.begin ?? node.from ?? node.timestamp;
      let end = node.end ?? node.endTime ?? node.end_time ?? node.to;
      if (text != null && start != null) {
        if (typeof start === 'string' && /:/.test(start)) start = parseCaptionTime(start);
        else start = Number(start);
        if (typeof end === 'string' && /:/.test(end)) end = parseCaptionTime(end);
        else end = Number(end);
        if (Number.isFinite(start) && Number.isFinite(end) && start > 100000) { start /= 1000; end /= 1000; }
        const clean = cleanCaptionText(text);
        if (Number.isFinite(start) && clean) {
          if (!Number.isFinite(end) || end <= start) end = start + 2.5;
          const k = start + '|' + clean;
          if (!seen.has(k)) { seen.add(k); out.push({ start, end, text: clean }); }
        }
      }
      for (const [k, v] of Object.entries(node)) if (typeof v === 'object') walk(v, depth + 1);
    };
    walk(value, 0);
    return out.sort((a, b) => a.start - b.start);
  }
  async function fetchCaptionUrl(url) {
    try {
      const u = new URL(url, location.href);
      if (!/^https?:$/.test(u.protocol)) return [];
      let raw = '';
      try {
        const r = await fetch(u.href, { credentials: 'omit', cache: 'no-store' });
        if (r.ok) raw = await r.text();
      } catch (_) {}
      if (!raw) {
        const fallback = await bg({ type: 'fetchCaptionResource', url: u.href });
        if (fallback && fallback.ok) raw = fallback.text;
      }
      if (!raw) return [];
      const parsed = parseCaptionText(raw);
      if (parsed.length) return parsed;
      try { return parseCaptionObject(JSON.parse(raw)); } catch (_) { return []; }
    } catch (_) { return []; }
  }
  async function mitOpenEdxTranscript(video) {
    const owner = video && (video.closest('.video[data-metadata]') || video.closest('[data-metadata]'));
    const candidates = owner ? [owner] : [...document.querySelectorAll('.video[data-metadata]')];
    for (const el of candidates) {
      let meta;
      try { meta = JSON.parse(el.getAttribute('data-metadata') || '{}'); } catch (_) { continue; }
      const template = meta.transcriptTranslationUrl;
      if (!template) continue;
      const root = meta.lmsRootURL || location.origin;
      let langs = meta.transcriptLanguages && typeof meta.transcriptLanguages === 'object'
        ? Object.keys(meta.transcriptLanguages) : [meta.transcriptLanguage || 'en'];
      if (!langs.length) langs = [meta.transcriptLanguage || 'en'];
      if (meta.transcriptAvailableTranslationsUrl) {
        try {
          const ar = await fetch(new URL(meta.transcriptAvailableTranslationsUrl, root), { credentials: 'omit' });
          if (ar.ok) {
            const data = await ar.json();
            const list = data.translations || data.languages || data.availableTranslations || data.available_translations || data;
            const values = Array.isArray(list) ? list : Object.keys(list || {});
            if (values.length) langs = values.map((x) => typeof x === 'string' ? x : (x.code || x.language || '')).filter(Boolean);
          }
        } catch (_) {}
      }
      const preferred = langs.includes(meta.transcriptLanguage || 'en') ? (meta.transcriptLanguage || 'en') : (langs.includes('en') ? 'en' : langs[0]);
      const url = new URL(template.replace('__lang__', encodeURIComponent(preferred)), root).href;
      const cues = await fetchCaptionUrl(url);
      if (cues.length) return { cues, lang: preferred };
    }
    return null;
  }
  async function extractGenericCaptions(video) {
    const records = [];
    try {
      const list = video.textTracks;
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        if (!/captions|subtitles/i.test(t.kind || '')) continue;
        if (t.mode === 'disabled') t.mode = 'hidden';
        const cues = t.cues;
        if (!cues || !cues.length) continue;
        const mapped = [...cues].map((c) => ({ start: c.startTime, end: c.endTime, text: cleanCaptionText(c.text) })).filter((c) => c.text && Number.isFinite(c.start) && c.end > c.start);
        if (mapped.length) records.push({ cues: mapped, lang: t.language || 'auto', label: t.label || '' });
      }
    } catch (_) {}
    if (records.length) {
      records.sort((a, b) => Number(/^en/i.test(b.lang)) - Number(/^en/i.test(a.lang)) || b.cues.length - a.cues.length);
      return records[0];
    }
    const trackEls = [...video.querySelectorAll('track[kind="captions"],track[kind="subtitles"],track')];
    for (const el of trackEls) {
      if (el.track && el.track.cues && el.track.cues.length) {
        const cues = [...el.track.cues].map((c) => ({ start: c.startTime, end: c.endTime, text: cleanCaptionText(c.text) })).filter((c) => c.text && c.end > c.start);
        if (cues.length) return { cues, lang: el.srclang || 'auto' };
      }
      const src = el.getAttribute('src');
      if (src) {
        const cues = await fetchCaptionUrl(src);
        if (cues.length) return { cues, lang: el.srclang || 'auto' };
      }
    }
    const mit = await mitOpenEdxTranscript(video);
    if (mit) return mit;
    // برخی پلیرها رونوشت زمان‌دار را خارج از عنصر video نمایش می‌دهند.
    const rows = [...document.querySelectorAll('[data-start][data-end],.transcript-line,.transcript-cue,.video-transcript li,[data-testid*=transcript]')];
    const domCues = [];
    for (const row of rows) {
      const rawStart = row.getAttribute('data-start') || row.getAttribute('data-time') || row.getAttribute('data-timestamp');
      let start = rawStart && /:/.test(rawStart) ? parseCaptionTime(rawStart) : Number(rawStart);
      const rawEnd = row.getAttribute('data-end');
      let end = rawEnd && /:/.test(rawEnd) ? parseCaptionTime(rawEnd) : Number(rawEnd);
      const text = cleanCaptionText(row.innerText || row.textContent);
      if (Number.isFinite(start) && text) { if (!Number.isFinite(end) || end <= start) end = start + 3; domCues.push({ start, end, text }); }
    }
    return domCues.length ? { cues: domCues.sort((a,b)=>a.start-b.start), lang: 'en' } : null;
  }
  async function bootstrapGeneric(video) {
    const myVid = S.vid;
    const alive = () => S.vid === myVid && video && video.isConnected && !S.cues.length;
    const titleNode = video.closest('.video')?.querySelector('h3,.video-title,[class*=title]');
    S.title = (titleNode?.textContent || video.getAttribute('aria-label') || document.querySelector('h1')?.textContent || document.title || 'Web video').trim().slice(0, 150);
    for (let attempt = 0; attempt < 12 && alive(); attempt++) {
      const found = await extractGenericCaptions(video);
      if (found && found.cues && found.cues.length) {
        const cues = found.cues.map((c) => ({ start: Math.max(0, Number(c.start) || 0), end: Math.max(Number(c.start) + 0.1, Number(c.end) || Number(c.start) + 2), text: cleanCaptionText(c.text) })).filter((c) => c.text).sort((a,b)=>a.start-b.start);
        const sig = `web|${found.lang}|${cues.length}|${cues[0].start}|${cues[cues.length-1].end}`;
        setCues(cues, found.lang || 'auto', false, sig);
        toast(`زیرنویس ویدیو شناسایی شد (${cues.length} جمله)`);
        return;
      }
      await sleep(900);
    }
    if (alive()) {
      S.live = true;
      updateActiveClass();
      toast('ترک زیرنویس پیدا نشد؛ در صورت ارائه زیرنویس زنده، متن لحظه‌ای جمع‌آوری می‌شود.');
    }
  }

  // اگر پلیر خودش درخواست زیرنویس نداد، مرحله‌به‌مرحله تلاش می‌کنیم
  async function bootstrap(myVid) {
    const alive = () => S.vid === myVid && !S.cues.length;
    await sleep(1500);
    if (!alive()) return;
    window.postMessage({ source: 'YTSUB_CS', type: 'getInfo' }, '*');
    await sleep(1200);
    if (!alive()) return;
    // مرحله ۲: دریافت مستقیم ترک از صفحه
    if (S.tracks.length) {
      const tl = S.s.tl.split('-')[0];
      const pick =
        S.tracks.find((t) => t.kind !== 'asr' && t.lang.split('-')[0] !== tl) ||
        S.tracks.find((t) => t.kind === 'asr') || S.tracks[0];
      if (pick && pick.url) window.postMessage({ source: 'YTSUB_CS', type: 'fetchTrack', url: pick.url }, '*');
      await sleep(1800);
      if (!alive()) return;
    }
    // مرحله ۳: روشن کردن CC تا پلیر خودش درخواست بدهد
    const btn = $('.ytp-subtitles-button');
    if (!btn || btn.style.display === 'none') {
      if (!S.tracks.length) toast('این ویدیو زیرنویس ندارد');
      return;
    }
    if (btn.getAttribute('aria-pressed') !== 'true') { btn.click(); S.ccForced = true; }
    await sleep(3500);
    if (!alive()) return;
    // مرحله ۴: حالت زنده — خواندن متن از DOM پلیر
    S.live = true;
    updateActiveClass();
    toast('حالت زنده فعال شد');
  }

  /* ------------------------------ ترجمه ------------------------------ */
  async function translateOne(text) {
    if (S.s.translationEngine === 'ai') {
      if (typeof aiTranslateSubtitleBatch !== 'function') throw new Error('موتور ترجمه هوش مصنوعی بارگذاری نشده است؛ افزونه را Reload کنید.');
      const result = await aiTranslateSubtitleBatch([{ id: 1, start: getVideo()?.currentTime || 0, end: (getVideo()?.currentTime || 0) + 2, text }], {
        sourceLang: S.lang, targetLang: S.s.tl, profile: translationProfile(), quality: S.s.translationQuality || 'balanced',
      });
      if (result.reviewWarning) S.aiStatus = result.reviewWarning;
      else S.aiStatus = result.reviewed ? 'ترجمه و بازبینی مستقل تکمیل شد.' : 'ترجمه هوش مصنوعی تکمیل شد.';
      return result.translations[0] || null;
    }
    const r = await bg({ type: 'translate', q: text, sl: S.lang, tl: S.s.tl });
    return r && r.ok ? (r.text || '').trim() : null;
  }

  function buildChunks() {
    S.chunks = [];
    const ai = S.s.translationEngine === 'ai';
    const n = S.cues.length;
    if (ai) {
      if (S.s.aiLiveMode !== false) {
        // v1.16: AI live mode works in small windows (40 cues) so the first translation
        // reaches the screen quickly. Playback is never paused: windows are ordered by
        // the playhead and each validated cue is applied the moment it arrives.
        const windowSize = 40;
        for (let a = 0; a < n; a += windowSize) {
          S.chunks.push({ a, b: Math.min(n, a + windowSize), st: 0, fail: 0, retryAt: 0, documentJob: true, liveWindow: true });
        }
      } else if (n) {
        S.chunks.push({ a: 0, b: n, st: 0, fail: 0, retryAt: 0, documentJob: true });
      }
      return;
    }
    const maxCues = 28;
    const maxChars = 5200;
    let a = 0;
    while (a < n) {
      let b = a, len = 0;
      while (b < n && b - a < maxCues) {
        const cue = S.subtitleDocument && S.subtitleDocument.cues[b];
        const text = cue ? cue.text : S.cues[b].text;
        const lineLength = String(text || '').length + 36; // id + timecode + JSON overhead
        if (b > a && len + lineLength > maxChars) break;
        len += lineLength;
        b++;
      }
      // Soft boundary: prefer a sentence end or a real pause near the batch limit.
      // Cues are never split or moved; this only chooses where the next API request begins.
      if (b < n && b - a > 4) {
        const floor = Math.max(a + Math.floor((b - a) * 0.72), b - 5);
        for (let j = b - 1; j >= floor; j--) {
          const text = String(S.cues[j].text || '').trim();
          const endsSentence = /[.!?؟。！？:;][\s"'”’)}\]]*$/.test(text);
          const pause = j + 1 < n && (S.cues[j + 1].start - S.cues[j].end) >= 1.15;
          if (endsSentence || pause) { b = j + 1; break; }
        }
      }
      if (b <= a) b = a + 1;
      S.chunks.push({ a, b, st: 0, fail: 0, retryAt: 0 });
      a = b;
    }
  }

  // v1.16: افزونه هرگز ویدیو را مکث، به‌عقب‌برگردان یا قفل نمی‌کند. این توابع فقط برای سازگاری
  // با فراخوانی‌های قدیمی باقی مانده‌اند و عمداً بی‌اثرند؛ کپشنِ هنوز ترجمه‌نشده با نشانگر وضعیت نمایش داده می‌شود.
  function pauseVideoInternally() { return false; }
  function lockAiPlaybackAtStart() { return true; }
  function prepareAiLiveBuffer() {
    S.aiPrebufferInitialized = true;
    S.aiPrebufferReady = true;
    S.aiPrebufferPaused = false;
    S.aiPrebufferPositionLocked = true;
    S.aiResumeIntent = false;
    S.aiStatus = S.aiStatus || '';
  }
  function cueAtOrAfter(time) {
    return window.YTS_LIVE_SYNC
      ? window.YTS_LIVE_SYNC.firstCueAtOrAfter(S.cues, time)
      : (findCue(time) >= 0 ? findCue(time) : S.cues.findIndex((cue) => cue.start >= time - 0.02));
  }

  function isTranslatedAtPosition(time) {
    if (window.YTS_LIVE_SYNC) return window.YTS_LIVE_SYNC.isTranslatedAt(S.cues, S.tr, time);
    const idx = cueAtOrAfter(time);
    return idx < 0 || (typeof S.tr[idx] === 'string' && !!S.tr[idx].trim());
  }

  function pauseAtUntranslatedCue() {}
  function requestAiResume() { return false; }
  function refreshAiSeekState() {}
  function resumeAiBufferIfReady() {}
  function handleAiMediaPlay() {}
  function handleAiMediaPause() {}
  function handleAiMediaSeeked() {}

  async function retranslate() {
    abortAiJob();
    clearTimeout(saveT); saveT = null;
    S.tr = new Array(S.cues.length).fill(null);
    S.prog = null; S.doneAt = 0;
    S.liveTr.clear();
    S.lastTranslateError = ''; S.aiStatus = '';
    resetAiPlaybackGate();
    buildChunks();
    S.rendered = '';
    const mySig = S.sig, myVid = S.vid;
    const mySettings = translationSettingsSignature(S.s) + '|' + S.aiCfgSignature;
    await loadCache(mySig);
    if (S.sig !== mySig || S.vid !== myVid || mySettings !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
    prepareAiLiveBuffer();
    pump();
  }

  function lastStarted(t) {
    let lo = 0, hi = S.cues.length - 1, ans = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (S.cues[m].start <= t) { ans = m; lo = m + 1; } else hi = m - 1;
    }
    return ans;
  }
  function invalidateCueIndex() {
    if (window.YTS_LIVE_SYNC && typeof window.YTS_LIVE_SYNC.invalidate === 'function') {
      window.YTS_LIVE_SYNC.invalidate(S.cues);
    }
  }

  function findCue(t) {
    if (window.YTS_LIVE_SYNC) return window.YTS_LIVE_SYNC.findActiveCue(S.cues, t, 0.05);
    const i = lastStarted(t + 0.05);
    for (let k = i; k >= 0; k--) {
      if (S.cues[k].end > t) return k;
      if (k < i && S.cues[k].end <= t && S.cues[k].start < t - 30) break;
    }
    return -1;
  }

  function pump() {
    if (!S.cues.length || sameLang() || !S.s.enabled) return;
    const now = Date.now();
    if (S.s.translationEngine === 'ai') {
      // v1.16: strictly one AI window at a time, but ordered by the playhead: the window
      // that contains (or follows) the current position is translated first, then the
      // following ones, then earlier ones. A failed window never blocks the others.
      if (S.pumping > 0) return;
      S.aiPrebufferReady = true;
      // v1.17: بلوک ناموفق برای همیشه نمی‌ماند؛ پس از مکث، خودکار دوباره امتحان می‌شود (حداکثر ۸ دور).
      for (const chunk of S.chunks) {
        if (chunk.st === 3 && (chunk.revive || 0) < 8 && chunk.retryAt <= now) { chunk.st = 0; chunk.fail = 0; chunk.revive = (chunk.revive || 0) + 1; }
      }
      const vNow = getVideo();
      const curIdx = Math.max(0, cueAtOrAfter(vNow ? vNow.currentTime : 0));
      const ready = S.chunks.filter((chunk) => chunk.st === 0 && chunk.retryAt <= now);
      const next = ready.find((chunk) => chunk.b > curIdx) || ready[0];
      if (next) runChunk(next);
      return;
    }

    const v = getVideo();
    const cur = Math.max(0, lastStarted(v ? v.currentTime : 0));
    let ci = S.chunks.findIndex((c) => cur < c.b);
    if (ci < 0) ci = S.chunks.length - 1;
    const order = [];
    const hiI = S.s.prefetchAll ? S.chunks.length - 1 : Math.min(S.chunks.length - 1, ci + 8);
    for (let i = ci; i <= hiI; i++) order.push(i);
    if (S.s.prefetchAll) for (let i = 0; i < ci; i++) order.push(i);
    else if (ci > 0) order.push(ci - 1);
    for (const i of order) {
      if (S.pumping >= 3) break;
      const c = S.chunks[i];
      if (c.st === 0 && c.retryAt <= now) runChunk(c);
    }
  }

  /* ذخیره‌ی تدریجی ترجمه‌ی AI: فایل SRT ترجمه‌شده با شناسه و تایم‌کد منبع پس از هر دسته کپشن به‌روز می‌شود. */
  let aiPersistTimer = null;
  const currentSettingsKey = () => translationSettingsSignature(S.s) + '|' + S.aiCfgSignature;
  function scheduleAiPersist(ctx, meta) {
    clearTimeout(aiPersistTimer);
    aiPersistTimer = setTimeout(() => { aiPersistTimer = null; persistAiTranslation(ctx, meta).catch(() => {}); }, 700);
  }
  async function persistAiTranslation(ctx, meta) {
    if (S.sig !== ctx.sig || S.vid !== ctx.vid || ctx.settings !== currentSettingsKey()) return;
    const candidateSrt = buildSrtFromDocument(true, S.tr);
    const translatedCount = S.tr.filter((x) => typeof x === 'string' && x.trim()).length;
    const key = 'subtitleTranslation:' + ctx.vid + ':' + mediaHash(ctx.sig) + ':' + ctx.tl + ':' + mediaHash(ctx.settings);
    await chrome.storage.local.set({
      [key]: {
        mediaId: ctx.vid, title: S.title || document.title, targetLanguage: ctx.tl,
        sourceSignature: ctx.sig, cueCount: translatedCount, totalCueCount: S.cues.length,
        complete: translatedCount === S.cues.length, mode: (meta && meta.mode) || 'live-window',
        partCount: meta && meta.partCount, provider: meta && meta.provider, model: meta && meta.model,
        translatedSrt: candidateSrt, lastCommittedRange: meta && meta.range, createdAt: Date.now(),
      },
    });
    if (S.sig !== ctx.sig || S.vid !== ctx.vid || ctx.settings !== currentSettingsKey()) return;
    S.translatedSrt = candidateSrt;
    const stored = await chrome.storage.local.get('subtitleTranslation_index');
    const index = (stored.subtitleTranslation_index || []).filter((k) => k !== key);
    index.push(key);
    while (index.length > 40) await chrome.storage.local.remove(index.shift());
    await chrome.storage.local.set({ subtitleTranslation_index: index });
    saveCacheSoon();
  }

  async function runChunk(c) {
    c.st = 1; S.pumping++;
    const jobController = S.s.translationEngine === 'ai' ? new AbortController() : null;
    if (jobController) S.aiAbortController = jobController;
    const mySig = S.sig, myVid = S.vid, myTl = S.s.tl;
    const mySettingsSignature = translationSettingsSignature(S.s) + '|' + S.aiCfgSignature;
    try {
      if (S.s.translationEngine === 'ai') {
        if (typeof aiTranslateSubtitleDocument !== 'function') throw new Error('موتور ترجمه فایل کامل هوش مصنوعی بارگذاری نشده است؛ افزونه را Reload کنید.');
        if (!S.subtitleDocument || !Array.isArray(S.subtitleDocument.cues) || S.subtitleDocument.cues.length !== S.cues.length) {
          S.subtitleDocument = buildSubtitleDocument(S.cues, S.lang, S.asr, S.sig);
        }
        // Persist and verify the complete source SRT before any AI request.
        await saveTranscript();
        if (S.sig !== mySig || S.vid !== myVid || mySettingsSignature !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
        const sourceDocKey = 'subtitleDoc:' + myVid;
        const savedSource = (await chrome.storage.local.get(sourceDocKey))[sourceDocKey];
        if (!savedSource || savedSource.signature !== mySig || savedSource.cueCount !== S.cues.length ||
            !savedSource.sourceSrt || !Array.isArray(savedSource.cues) || savedSource.cues.length !== S.cues.length) {
          throw new Error('فایل کامل زیرنویس اصلی در ذخیره‌سازی تأیید نشد؛ درخواست AI ارسال نشد.');
        }
        const persistedFingerprint = cueContentFingerprint(savedSource.cues.map((row) => ({
          start: Number(row.startMs) / 1000, end: Number(row.endMs) / 1000, text: row.text,
        })));
        if (persistedFingerprint !== S.sourceContentSig) {
          throw new Error('اثر انگشت محتوای فایل ذخیره‌شده با ترک فعال برابر نیست؛ برای جلوگیری از ترجمه‌ی ویدیوی اشتباه، ارسال متوقف شد.');
        }

        // The persisted, verified source document is authoritative.
        const liveWindow = S.s.aiLiveMode !== false;
        const baseIdx = liveWindow ? c.a : 0;
        const windowRows = liveWindow ? savedSource.cues.slice(c.a, c.b) : savedSource.cues;
        const rangeEnd = liveWindow ? c.b : S.cues.length;
        // On a retry only the cues that are still missing are sent (earlier ones are already on screen).
        const todo = windowRows.filter((row, k) => !(typeof S.tr[baseIdx + k] === 'string' && S.tr[baseIdx + k].trim()));
        if (!todo.length) { c.st = 2; return; }
        const windowDocument = Object.assign({}, savedSource, { cues: todo, cueCount: todo.length, termIndex: savedSource.termIndex || '' });
        const expectedCount = todo.length;
        const windowNo = S.chunks.indexOf(c) + 1;
        const ctx = { vid: myVid, sig: mySig, tl: myTl, settings: mySettingsSignature };
        S.aiStatus = liveWindow
          ? `ارسال بلوک ${windowNo} (کپشن‌های ${c.a + 1} تا ${c.b}) برای ترجمه…`
          : 'فایل کامل SRT ذخیره شد؛ در حال ترجمه یکپارچه…';
        updateProgress();
        let firstApplied = false;
        // هر کپشنِ معتبر همان لحظه (با شناسه و تایم‌کد منبع) روی ویدیو اعمال و ذخیره می‌شود.
        const applyCues = (items) => {
          if (S.sig !== mySig || S.vid !== myVid || S.s.tl !== myTl) return;
          let applied = 0;
          for (const item of items) {
            const gi = Number(item.id) - 1;
            const text = String(item.text || '').trim();
            if (!text || !(gi >= 0 && gi < S.cues.length) || !savedSource.cues[gi] || savedSource.cues[gi].id !== item.id) continue;
            S.tr[gi] = text;
            applied++;
          }
          if (!applied) return;
          S.rendered = '';
          if (!firstApplied) { firstApplied = true; toast('اولین ترجمه‌ها روی ویدیو اعمال شد؛ پخش بدون توقف ادامه دارد.'); }
          S.aiStatus = `${applied} کپشن اعمال شد — بلوک ${windowNo}`;
          scheduleAiPersist(ctx, { mode: 'live-window', range: [c.a, rangeEnd] });
          updateProgress();
        };
        const result = await aiTranslateSubtitleDocument(windowDocument, {
          sourceLang: S.lang,
          targetLang: S.s.tl,
          profile: translationProfile(),
          quality: S.s.translationQuality || 'balanced',
          signal: jobController ? jobController.signal : undefined,
          onCues: applyCues,
          onProgress: (progress) => {
            if (S.sig !== mySig) return;
            if (progress.phase === 'prepared') {
              S.aiStatus = `بلوک ${windowNo}: ${expectedCount} کپشن در ${progress.total} درخواست آماده شد.`;
            } else if (progress.phase === 'sending') {
              S.aiStatus = `بلوک ${windowNo}: در انتظار پاسخ هوش مصنوعی (${progress.part}/${progress.total})…`;
            } else if (progress.phase === 'rate-limit-wait') {
              S.aiStatus = `محدودیت موقت ارائه‌دهنده؛ تلاش مجدد پس از ${Math.ceil(progress.waitMs / 1000)} ثانیه.`;
            } else if (progress.phase === 'retry-partition') {
              S.aiStatus = `پاسخ خوانا نبود؛ همین بخش به دو زیربخش تقسیم شد (${progress.part}.${progress.subPart}).`;
            } else if (progress.phase === 'repair') {
              S.aiStatus = `بلوک ${windowNo}: ${progress.pendingCount} کپشن ناقص دوباره درخواست می‌شود (دور ${progress.round}).`;
            } else if (progress.phase === 'web-stage') {
              const labels = { queued: 'در صف تب هوش مصنوعی', 'checking-page': 'بررسی صفحه', 'fresh-thread': 'آماده‌سازی گفتگو', typing: 'درج متن در کادر', sending: 'ارسال پیام', sent: 'ارسال شد؛ در انتظار پاسخ', waiting: 'دریافت زنده‌ی پاسخ', 'marker-seen': 'پایان پاسخ تأیید شد', 'no-response-dom': 'پاسخ در صفحه هنوز شناسایی نشد (در حال جست‌وجوی روش جایگزین)' };
              if (labels[progress.stage]) S.aiStatus = `بلوک ${windowNo}: ${labels[progress.stage]}…`;
            } else if (progress.phase === 'part-complete') {
              S.aiStatus = `بلوک ${windowNo}: بخش ${progress.part}/${progress.total} دریافت و اعمال شد.`;
            }
            updateProgress();
          },
        });
        if (S.sig !== mySig || S.s.tl !== myTl || mySettingsSignature !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
        // Safety net: cues returned in the final result but not yet applied by onCues.
        applyCues((result.translations || []).map((text, k) => ({ id: todo[k] && todo[k].id, text })).filter((x) => x.id != null));
        clearTimeout(aiPersistTimer); aiPersistTimer = null;
        await persistAiTranslation(ctx, { mode: liveWindow ? 'live-window' : result.mode, range: [c.a, rangeEnd], provider: result.provider, model: result.model, partCount: result.partCount });
        if (S.sig !== mySig || S.vid !== myVid || mySettingsSignature !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
        const stillMissing = [];
        for (let i = c.a; i < (liveWindow ? c.b : S.cues.length); i++) if (!(typeof S.tr[i] === 'string' && S.tr[i].trim())) stillMissing.push(i + 1);
        if (stillMissing.length) {
          throw new Error(`${stillMissing.length} کپشن از بلوک ${windowNo} برنگشت؛ فقط همین‌ها دوباره درخواست می‌شوند (نمونه: ${stillMissing.slice(0, 4).join('، ')}).`);
        }
        c.st = 2;
        const translatedCount = S.tr.filter((x) => typeof x === 'string' && x.trim()).length;
        S.aiStatus = translatedCount === S.cues.length
          ? `ترجمه کامل شد؛ هر ${S.cues.length} کپشن اعمال و ذخیره شده است.`
          : `بلوک ${windowNo} کامل شد؛ بلوک بعدی بلافاصله ادامه می‌یابد.`;
        if (result.reviewed) S.aiStatus += ' بازبینی مستقل نیز انجام شد.';
        S.lastTranslateError = '';
        S.rendered = '';
        saveCacheSoon();
      } else {
        const indexes = [];
        for (let i = c.a; i < c.b; i++) if (S.tr[i] == null) indexes.push(i);
        const texts = indexes.map((i) => S.cues[i].text);
        if (texts.length) {
          let out = null;
          const res = await bg({ type: 'translate', q: texts.join('\n'), sl: S.lang, tl: S.s.tl });
          if (res && res.ok) {
            const lines = res.text.split('\n').map((s) => s.trim());
            while (lines.length > texts.length && lines[lines.length - 1] === '') lines.pop();
            if (lines.length === texts.length) out = lines;
          }
          if (!out) {
            out = await Promise.all(texts.map((t) => translateOne(t)));
            if (out.every((x) => x == null)) throw new Error('ترجمه گوگل ناموفق بود.');
          }
          if (S.sig !== mySig || S.s.tl !== myTl || mySettingsSignature !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
          out.forEach((t, i) => { S.tr[indexes[i]] = t || ''; });
          saveCacheSoon();
        }
        c.st = 2;
      }
      if (S.sig !== mySig || S.s.tl !== myTl || mySettingsSignature !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
      c.st = 2;
      S.lastTranslateError = '';
      saveCacheSoon();
    } catch (e) {
      if (S.sig !== mySig || S.vid !== myVid || mySettingsSignature !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
      if (e && e.name === 'AbortError') {
        c.st = 0;
      } else {
        c.fail = e && e.fatal ? 4 : c.fail + 1;
        c.st = c.fail >= 4 ? 3 : 0;
        c.retryAt = Date.now() + (c.st === 3 ? 15000 * ((c.revive || 0) + 1) : 2500 * c.fail);
        S.lastTranslateError = String(e && e.message || e).slice(0, 220);
        S.aiStatus = S.lastTranslateError;
        if (c.fail === 1) toast('خطای ترجمه: ' + S.lastTranslateError.slice(0, 90));
      }
    } finally {
      if (jobController && S.aiAbortController === jobController) S.aiAbortController = null;
      S.pumping = Math.max(0, S.pumping - 1);
      setTimeout(pump, 120);
    }
  }
  function indexesAllTranslated(a, b) {
    for (let i = a; i < b; i++) if (typeof S.tr[i] !== 'string' || !S.tr[i].trim()) return false;
    return true;
  }

  // Version AI cache independently so old per-batch v1.6 results can never be
  // mistaken for a validated whole-SRT document translation.
  const cacheKey = () => `tc:v2:${S.vid}:${mediaHash(S.sig)}:${S.lang}:${S.asr ? 1 : 0}:${S.s.tl}:${S.s.translationEngine || 'google'}:${S.s.translationEngine === 'ai' ? (S.s.aiLiveMode !== false ? 'live100-v2:' : 'document-v2:') : ''}${S.s.translationQuality || 'balanced'}:${translationSettingsSignature(S.s)}:${S.aiCfgSignature}`;
  async function loadCache(sig) {
    const expected = {
      vid: S.vid,
      sig,
      cueCount: S.cues.length,
      settings: translationSettingsSignature(S.s) + '|' + S.aiCfgSignature,
    };
    try {
      const k = cacheKey();
      const o = (await chrome.storage.local.get(k))[k];
      if (S.vid !== expected.vid || S.sig !== expected.sig || S.cues.length !== expected.cueCount ||
          expected.settings !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
      if (!o || o.schema !== 2 || o.signature !== expected.sig || o.n !== expected.cueCount || !Array.isArray(o.tr) || o.tr.length !== expected.cueCount) return;
      // Empty strings and sparse values are never considered completed captions.
      S.tr = o.tr.map((value) => typeof value === 'string' && value.trim() ? value : null);
      for (const c of S.chunks) {
        let all = true;
        for (let i = c.a; i < c.b; i++) if (typeof S.tr[i] !== 'string' || !S.tr[i].trim()) { all = false; break; }
        if (all) c.st = 2;
      }
    } catch (e) {}
  }
  function saveCacheSoon() {
    clearTimeout(saveT);
    const expected = {
      vid: S.vid,
      sig: S.sig,
      settings: translationSettingsSignature(S.s) + '|' + S.aiCfgSignature,
    };
    saveT = setTimeout(() => { saveT = null; saveCache(expected); }, 1500);
  }
  async function saveCache(expected) {
    if (!expected || S.vid !== expected.vid || S.sig !== expected.sig ||
        expected.settings !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
    try {
      const k = cacheKey();
      const record = {
        schema: 2,
        signature: expected.sig,
        n: S.cues.length,
        tr: S.tr.map((x) => (typeof x === 'string' && x.trim() ? x : null)),
        savedAt: Date.now(),
      };
      await chrome.storage.local.set({ [k]: record });
      if (S.vid !== expected.vid || S.sig !== expected.sig ||
          expected.settings !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
      let { tc_index = [] } = await chrome.storage.local.get('tc_index');
      if (S.vid !== expected.vid || S.sig !== expected.sig ||
          expected.settings !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
      tc_index = tc_index.filter((x) => x !== k);
      tc_index.push(k);
      while (tc_index.length > 30) await chrome.storage.local.remove(tc_index.shift());
      if (S.vid !== expected.vid || S.sig !== expected.sig ||
          expected.settings !== translationSettingsSignature(S.s) + '|' + S.aiCfgSignature) return;
      await chrome.storage.local.set({ tc_index });
    } catch (e) {}
  }

  /* ------------------------- نوار پیشرفت ترجمه ------------------------- */
  function updateProgress() {
    const p = getPlayer();
    if (!p) return;
    let strip = document.getElementById('ytsub-strip');
    let pill = document.getElementById('ytsub-pill');
    const on = S.s.enabled && S.cues.length && !sameLang() && !!getVideo();
    if (!on) {
      if (strip) strip.style.display = 'none';
      if (pill) pill.style.display = 'none';
      return;
    }
    if (!strip || strip.parentElement !== p) {
      if (strip) strip.remove();
      strip = h('div'); strip.id = 'ytsub-strip'; p.appendChild(strip); S.stripSig = '';
    }
    if (!pill || pill.parentElement !== p) {
      if (pill) pill.remove();
      pill = h('div'); pill.id = 'ytsub-pill';
      pill.title = 'پیشرفت ترجمه زیرنویس (اگر بخش ناموفق باشد، کلیک = تلاش مجدد)';
      ['mousedown', 'mouseup', 'dblclick', 'contextmenu'].forEach((ev) => pill.addEventListener(ev, (e) => e.stopPropagation()));
      pill.addEventListener('click', (e) => {
        e.stopPropagation();
        S.chunks.forEach((c) => { if (c.st === 3) { c.st = 0; c.fail = 0; c.retryAt = 0; } });
        pump();
      });
      p.appendChild(pill);
    }
    strip.style.display = '';
    const v = getVideo();
    const dur = (v && isFinite(v.duration) && v.duration) || S.cues[S.cues.length - 1].end;
    const sg = S.sig + '|' + Math.round(dur);
    if (S.stripSig !== sg) {
      strip.textContent = '';
      S.chunks.forEach((c, i) => {
        const el = h('i');
        const st = S.cues[c.a].start;
        const en = S.chunks[i + 1] ? S.cues[S.chunks[i + 1].a].start : dur;
        el.style.left = (st / dur) * 100 + '%';
        el.style.width = Math.max(0.3, ((en - st) / dur) * 100) + '%';
        strip.appendChild(el);
      });
      S.stripSig = sg;
    }
    let done = 0;
    for (const x of S.tr) if (x != null) done++;
    const n = S.cues.length;
    let failed = 0;
    const running = S.chunks.some((c) => c.st === 1);
    S.chunks.forEach((c, i) => {
      if (c.st === 3) failed++;
      const el = strip.children[i];
      const cls = c.st === 2 ? 'ok' : c.st === 1 ? 'run' : c.st === 3 ? 'bad' : '';
      if (el && el.className !== cls) el.className = cls;
    });
    const now = Date.now();
    if (!S.prog) S.prog = { t0: now, d0: done };
    const pct = Math.floor((done / n) * 100);
    let text = '';
    if (done >= n) {
      if (!S.doneAt) S.doneAt = now;
      text = (S.s.translationEngine === 'ai' ? '✓ ترجمه هوش مصنوعی کامل و روی ویدیو اعمال شد (' : '✓ ترجمه کامل شد (') + n + ' زیرنویس)';
    } else {
      text = S.s.translationEngine === 'ai'
        ? `ترجمه هوش مصنوعی ${pct}٪ — ${done} از ${n} کپشن${running ? ' — ⏳ در حال ترجمه' : ''}${S.aiStatus ? ' — ' + S.aiStatus.slice(0, 80) : ''}`
        : `ترجمه: ${pct}٪ — ${done} از ${n} جمله، ${n - done} مانده`;
      const el = (now - S.prog.t0) / 1000;
      const rate = (done - S.prog.d0) / el;
      if (el > 3 && rate > 0) text += ` (≈ ${Math.ceil((n - done) / rate)} ثانیه)`;
      if (failed) text += ` — ⚠ ${failed} بخش ناموفق، کلیک برای تلاش مجدد`;
      if (S.lastTranslateError) text += ` — خطا: ${S.lastTranslateError.slice(0, 90)}`;
    }
    if (pill.textContent !== text) pill.textContent = text;
    pill.style.setProperty('--p', Math.min(100, pct) + '%');
    pill.classList.toggle('done', done >= n);
    pill.classList.toggle('warn', failed > 0);
    pill.style.display = S.doneAt && now - S.doneAt > 5000 ? 'none' : '';
  }

  /* ------------------------------ نمایش ------------------------------ */
  const segCache = {};
  function tokenize(text) {
    try {
      const key = S.lang;
      const seg = segCache[key] || (segCache[key] = new Intl.Segmenter(S.lang === 'auto' ? undefined : S.lang, { granularity: 'word' }));
      return [...seg.segment(text)].map((x) => ({ t: x.segment, w: !!x.isWordLike }));
    } catch (e) {
      return text.split(/(\s+|[.,!?;:"()«»]+)/).filter(Boolean).map((t) => ({ t, w: /\p{L}/u.test(t) }));
    }
  }

  function fillOrig(el, text) {
    el.textContent = '';
    el.dir = isRtl(S.lang) ? 'rtl' : 'ltr';
    for (const tk of tokenize(text)) {
      if (!tk.w) { el.appendChild(document.createTextNode(tk.t)); continue; }
      const sp = h('span', 'ytsub-w', tk.t);
      const it = S.vocab[ytsVocabKey(S.lang, tk.t)];
      if (it) {
        const mastered = (it.box || 0) >= 5;
        if (S.s.highlightSaved) sp.classList.add(mastered ? 'ytsub-mastered' : 'ytsub-saved');
        if (S.s.cloze && !mastered) sp.classList.add('ytsub-cloze');
      }
      el.appendChild(sp);
    }
  }

  function nativeText() {
    if (isYtPage()) {
      const segs = document.querySelectorAll('.ytp-caption-window-container .ytp-caption-segment');
      return [...segs].map((s) => s.textContent).join(' ').replace(/\s+/g, ' ').trim();
    }
    const v = getVideo();
    if (!v || !v.textTracks) return '';
    const pieces = [];
    for (let i = 0; i < v.textTracks.length; i++) {
      const t = v.textTracks[i];
      if (!/captions|subtitles/i.test(t.kind || '') || !t.activeCues) continue;
      for (const c of t.activeCues) if (c.text) pieces.push(c.text);
    }
    return cleanCaptionText(pieces.join(' '));
  }

  function tick(frameTime, frameOnly = false) {
    if (!frameOnly) syncVid();
    const ov = ensureOverlay();
    if (!ov) return;
    if (!frameOnly) {
      ensureButton();
      ensureAiButton();
      ensureExportButton();
    }
    if (!frameOnly || Date.now() - S.lastProgressAt > 500) { S.lastProgressAt = Date.now(); updateProgress(); }
    const show = S.s.enabled && !!getVideo();
    ov.style.display = show ? '' : 'none';
    if (!show) return;
    const v = getVideo();
    if (!v) return;
    const mediaTime = Number.isFinite(frameTime) ? frameTime : v.currentTime;

    // fallback for players that expose live captions through TextTrack but have no downloadable cue list.
    if (!isYtPage() && S.live && (!frameOnly || Date.now() - S.lastLivePollAt > 250)) {
      S.lastLivePollAt = Date.now();
      const liveText = nativeText();
      if (liveText) {
        const previous = S.cues[S.cues.length - 1];
        if (liveText !== S.liveLast) {
          if (previous) previous.end = Math.max(previous.start + 0.2, v.currentTime);
          const index = S.cues.length;
          S.cues.push({ start: v.currentTime, end: v.currentTime + 2.5, text: liveText });
          S.tr.push(S.s.translationEngine === 'ai' ? '' : '…');
          invalidateCueIndex();
          S.liveLast = liveText;
          if (Date.now() - S.liveSaveAt > 1800) { S.liveSaveAt = Date.now(); saveTranscript(); }
          if (S.s.translationEngine === 'ai') {
            S.aiPrebufferInitialized = true;
            S.aiPrebufferReady = true;
            S.aiStatus = 'این پلیر فقط کپشن زنده و بدون فایل کامل SRT/VTT ارائه می‌کند؛ ترجمه AI دسته‌ای ۱۰۰تایی در این حالت فعال نیست. برای این ویدیو ترک کامل زیرنویس لازم است.';
          } else {
            translateOne(liveText).then((t) => { if (S.cues[index] && S.cues[index].text === liveText) { S.tr[index] = t || ''; S.rendered = ''; } }).catch((e) => { S.lastTranslateError = String(e && e.message || e).slice(0, 180); });
          }
        } else if (previous) {
          const nextEnd = Math.max(previous.end, v.currentTime + 0.5);
          if (nextEnd !== previous.end) { previous.end = nextEnd; invalidateCueIndex(); }
        }
      }
    }
    let key = '', cue = null, tr = null;
    if (S.cues.length) {
      const idx = findCue(mediaTime);
      if (idx !== S.idx) { S.idx = idx; S.pausedIdx = -1; }
      if (idx >= 0) {
        cue = S.cues[idx];
        tr = sameLang() ? '' : S.tr[idx];
        key = 'c' + idx;
        // توقف خودکار در پایان جمله
        if (S.s.autoPause && !v.paused && S.pausedIdx !== idx && v.currentTime >= cue.end - 0.15) {
          S.pausedIdx = idx;
          v.pause();
        }
      }
    } else if (S.live) {
      const text = nativeText();
      if (text) {
        cue = { text, start: v.currentTime, end: v.currentTime + 2 };
        key = 'l:' + text;
        if (sameLang()) tr = '';
        else if (S.s.translationEngine === 'ai') tr = 'برای ترجمه AI، فایل کامل زیرنویس لازم است';
        else if (S.liveTr.has(text)) tr = S.liveTr.get(text);
        else {
          S.liveTr.set(text, null);
          if (S.liveTr.size > 300) S.liveTr.clear();
          translateOne(text).then((t) => { S.liveTr.set(text, t || ''); });
        }
      }
    }
    S.cur = cue ? { cue, tr } : null;

    const sig = `${key}|${tr == null ? 'n' : tr}|${S.ver}|${S.s.mode}|${S.s.blurTr}`;
    if (sig === S.rendered) return;
    S.rendered = sig;

    const box = ov.firstChild;
    const oEl = box.firstChild, tEl = box.lastChild;
    box.style.display = cue ? '' : 'none';
    ov.classList.toggle('ytsub-blur', !!S.s.blurTr);
    if (!cue) return;
    fillOrig(oEl, cue.text);
    oEl.style.display = (S.s.mode === 'tr' && typeof tr === 'string' && tr.trim()) ? 'none' : '';
    tEl.dir = isRtl(S.s.tl) ? 'rtl' : 'ltr';
    tEl.style.direction = isRtl(S.s.tl) ? 'rtl' : 'ltr';
    tEl.style.unicodeBidi = 'plaintext';
    const pendingTr = !sameLang() && (tr == null || (typeof tr === 'string' && !tr.trim() && S.s.translationEngine === 'ai'));
    tEl.textContent = pendingTr ? '⏳ در حال ترجمه…' : tr;
    tEl.classList.toggle('ytsub-pending', !!pendingTr);
    tEl.style.display = S.s.mode === 'orig' || (tr === '' && !pendingTr) ? 'none' : '';
  }

  /* -------------------------- لغت‌یاب و ذخیره -------------------------- */
  function onOverlayClick(e) {
    const w = e.target.closest && e.target.closest('.ytsub-w');
    if (!w) return;
    if (String(window.getSelection()).trim()) return; // انتخاب عبارت در mouseup پردازش می‌شود
    lookup(w.textContent, w.getBoundingClientRect());
  }
  function onOverlayMouseUp() {
    setTimeout(() => {
      const sel = window.getSelection();
      const txt = String(sel).replace(/\s+/g, ' ').trim();
      if (!txt || !/\s/.test(txt) || txt.length > 200) return;
      const rect = sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
      sel.removeAllRanges();
      if (rect) lookup(txt, rect);
    }, 0);
  }

  function speak(text, lang) {
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang && lang !== 'auto' ? lang : 'en-US';
      u.rate = 0.9;
      speechSynthesis.speak(u);
    } catch (e) {}
  }

  async function lookup(text, rect) {
    text = text.trim();
    if (!text) return;
    const v = getVideo();
    const ctx = {
      text: S.cur ? S.cur.cue.text : '',
      tr: S.cur ? S.cur.tr || '' : '',
      time: v ? v.currentTime : 0,
    };
    if (S.s.pauseOnClick && v && !v.paused) { v.pause(); S.popPausedVideo = true; }
    const phrase = /\s/.test(text);
    showPop({ loading: true, word: text }, rect, ctx);
    const res = await bg({ type: 'lookup', q: text, sl: S.lang, tl: S.s.tl, phrase });
    if (!S.pop || S.pop.word !== text) return;
    if (!res || !res.ok) showPop({ error: true, word: text }, rect, ctx);
    else showPop(res, rect, ctx);
  }

  function closePop(resume) {
    const p = document.getElementById('ytsub-pop');
    if (p) p.remove();
    S.pop = null;
    if (resume && S.popPausedVideo) {
      const v = getVideo();
      if (v && v.paused) v.play();
    }
    S.popPausedVideo = false;
  }

  function showPop(info, rect, ctx) {
    const player = getPlayer();
    if (!player) return;
    let pop = document.getElementById('ytsub-pop');
    if (pop) pop.remove();
    pop = h('div');
    pop.id = 'ytsub-pop';
    pop.dir = isRtl(S.s.tl) ? 'rtl' : 'ltr';
    ['mousedown', 'mouseup', 'click', 'dblclick', 'pointerdown', 'contextmenu'].forEach((ev) =>
      pop.addEventListener(ev, (e) => e.stopPropagation())
    );

    const head = h('div', 'ytsub-pop-head');
    const title = h('div', 'ytsub-pop-word', info.word);
    title.dir = isRtl(S.lang) ? 'rtl' : 'ltr';
    const spk = h('button', 'ytsub-ic', '🔊');
    spk.title = 'تلفظ';
    spk.onclick = () => speak(info.word, S.lang);
    const cls = h('button', 'ytsub-ic', '✕');
    cls.title = 'بستن (Esc)';
    cls.onclick = () => closePop(true);
    head.append(title, spk);

    const key = ytsVocabKey(S.lang, info.word);
    let saveBtn = null;
    if (!info.loading && !info.error) {
      saveBtn = h('button', 'ytsub-save');
      saveBtn.dataset.key = key;
      saveBtn.onclick = () => toggleSave(info, ctx);
      head.append(saveBtn);
    }
    head.append(cls);
    pop.appendChild(head);

    if (info.loading) pop.appendChild(h('div', 'ytsub-pop-muted', 'در حال ترجمه…'));
    else if (info.error) pop.appendChild(h('div', 'ytsub-pop-muted', 'خطا در ارتباط با گوگل ترنسلیت. دوباره تلاش کنید.'));
    else {
      if (info.translit) pop.appendChild(h('div', 'ytsub-pop-translit', '/' + info.translit + '/'));
      pop.appendChild(h('div', 'ytsub-pop-main', info.translation));
      for (const d of info.dict || []) {
        const row = h('div', 'ytsub-pop-dict');
        row.append(h('span', 'ytsub-pos', YTS_POS[d.pos] || d.pos || ''), h('span', null, d.terms.join('، ')));
        pop.appendChild(row);
      }
      if (info.defs && info.defs.length) {
        const box = h('div', 'ytsub-pop-defs');
        box.dir = isRtl(S.lang) ? 'rtl' : 'ltr';
        for (const d of info.defs) {
          const r = h('div', 'ytsub-def');
          r.appendChild(h('span', 'ytsub-pos', d.pos || ''));
          r.appendChild(document.createTextNode(' ' + d.gloss));
          if (d.example) r.appendChild(h('div', 'ytsub-ex', '“' + d.example + '”'));
          box.appendChild(r);
        }
        pop.appendChild(box);
      }
      if (info.examples && info.examples.length) {
        const box = h('div', 'ytsub-pop-defs');
        box.dir = isRtl(S.lang) ? 'rtl' : 'ltr';
        info.examples.forEach((x) => box.appendChild(h('div', 'ytsub-ex', '• ' + x)));
        pop.appendChild(box);
      }
    }
    player.appendChild(pop);
    S.pop = { word: info.word, info, ctx };
    if (saveBtn) refreshPopSaveState();
    placePop(pop, rect, player);
  }

  function placePop(pop, rect, player) {
    const pr = player.getBoundingClientRect();
    const w = pop.offsetWidth;
    let left = rect.left - pr.left + rect.width / 2;
    left = Math.max(w / 2 + 8, Math.min(pr.width - w / 2 - 8, left));
    pop.style.left = left + 'px';
    pop.style.bottom = Math.max(8, pr.bottom - rect.top + 10) + 'px';
  }

  function refreshPopSaveState() {
    const b = $('#ytsub-pop .ytsub-save');
    if (!b) return;
    const saved = !!S.vocab[b.dataset.key];
    b.textContent = saved ? '★ ذخیره شد' : '☆ ذخیره';
    b.classList.toggle('saved', saved);
  }

  async function toggleSave(info, ctx) {
    try {
      const key = ytsVocabKey(S.lang, info.word);
      const { vocab = {} } = await chrome.storage.local.get('vocab');
      if (vocab[key]) delete vocab[key];
      else {
        const t = (S.title || document.title.replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '')).slice(0, 120);
        vocab[key] = {
          key, word: info.word, lang: S.lang, tl: S.s.tl,
          translation: info.translation, translit: info.translit || '',
          pos: (info.dict && info.dict[0] && info.dict[0].pos) || '',
          alt: (info.dict || []).flatMap((d) => d.terms.slice(0, 3)).slice(0, 6),
          context: ctx.text, contextTr: ctx.tr, vid: S.vid, url: S.sourceUrl || location.href, title: t,
          time: Math.floor(ctx.time), added: Date.now(),
          box: 0, due: Date.now(), reps: 0, lapses: 0,
        };
      }
      await chrome.storage.local.set({ vocab });
    } catch (e) { toast('ذخیره ناموفق بود (افزونه را رفرش کنید)'); }
  }

  document.addEventListener('mousedown', (e) => {
    if (S.pop && !e.target.closest('#ytsub-pop') && !e.target.closest('.ytsub-w')) closePop(false);
  }, true);

  /* ---------------------------- میانبرها ---------------------------- */
  function seekCue(dir) {
    const v = getVideo();
    if (!v || !S.cues.length) return;
    let i = S.idx >= 0 ? S.idx : lastStarted(v.currentTime);
    i = Math.max(0, Math.min(S.cues.length - 1, i + dir));
    v.currentTime = S.cues[i].start;
    S.pausedIdx = -1;
    if (v.paused) v.play();
  }
  function replayCue() {
    const v = getVideo();
    if (!v || !S.cues.length) return;
    const i = S.idx >= 0 ? S.idx : lastStarted(v.currentTime);
    if (i < 0) return;
    v.currentTime = S.cues[i].start;
    S.pausedIdx = -1;
    v.play();
  }
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (!S.s.enabled || !getVideo()) return;
    if (e.key === 'Escape' && S.pop) { closePop(true); return; }
    const k = e.key.toLowerCase();
    if (k === 'a') seekCue(-1);
    else if (k === 'd') seekCue(1);
    else if (k === 'r') replayCue();
    else if (k === 'q') {
      chrome.storage.sync.set({ autoPause: !S.s.autoPause });
      toast(!S.s.autoPause ? 'توقف خودکار در پایان هر جمله: روشن' : 'توقف خودکار: خاموش');
    } else if (k === 'v') {
      const order = ['both', 'tr', 'orig'];
      const names = { both: 'اصل + ترجمه', tr: 'فقط ترجمه', orig: 'فقط اصل' };
      const n = order[(order.indexOf(S.s.mode) + 1) % 3];
      chrome.storage.sync.set({ mode: n });
      toast('حالت نمایش: ' + names[n]);
    }
  }, true);

  // Frame-accurate subtitle rendering: use requestVideoFrameCallback where
  // available, while keeping a low-frequency heartbeat for controls/progress.
  let tickTimer = null, healthTimer = null, mediaObserver = null, settingsReady = false;
  let frameVideo = null, frameCallbackId = null, frameRafId = null;
  function stopFrameSync() {
    if (frameVideo && frameCallbackId != null && typeof frameVideo.cancelVideoFrameCallback === 'function') {
      try { frameVideo.cancelVideoFrameCallback(frameCallbackId); } catch (_) {}
    }
    if (frameRafId != null) { try { cancelAnimationFrame(frameRafId); } catch (_) {} }
    frameVideo = null; frameCallbackId = null; frameRafId = null;
  }
  function startFrameSync(video) {
    if (!video || (frameVideo === video && (frameCallbackId != null || frameRafId != null))) return;
    stopFrameSync();
    frameVideo = video;
    if (typeof video.requestVideoFrameCallback === 'function') {
      const onFrame = (_now, metadata) => {
        if (frameVideo !== video || !video.isConnected) return;
        frameCallbackId = null;
        try { tick(Number.isFinite(metadata && metadata.mediaTime) ? metadata.mediaTime : video.currentTime, true); } catch (_) {}
        try { frameCallbackId = video.requestVideoFrameCallback(onFrame); } catch (_) { frameCallbackId = null; }
      };
      try { frameCallbackId = video.requestVideoFrameCallback(onFrame); } catch (_) { frameCallbackId = null; }
      if (frameCallbackId != null) return;
    }
    // Fallback for browsers/embedded players without rVFC: rAF samples the media
    // clock at display refresh cadence (heartbeat remains for background tabs).
    const onRaf = () => {
      if (frameVideo !== video || !video.isConnected) { frameRafId = null; return; }
      if (!video.paused && !video.ended) { try { tick(video.currentTime, true); } catch (_) {} }
      else { try { tick(video.currentTime, true); } catch (_) {} frameRafId = null; return; }
      frameRafId = requestAnimationFrame(onRaf);
    };
    try { frameRafId = requestAnimationFrame(onRaf); } catch (_) { frameRafId = null; }
  }

  document.addEventListener('pause', (event) => {
    if (event.target && event.target.tagName === 'VIDEO') {
      handleAiMediaPause(event.target);
      if (frameVideo === event.target) stopFrameSync();
    }
  }, true);
  document.addEventListener('seeked', (event) => {
    if (event.target && event.target.tagName === 'VIDEO') handleAiMediaSeeked(event.target);
  }, true);

  function startMediaLoops() {
    if (!settingsReady || tickTimer || !getVideo()) return;
    syncVid();
    if (mediaObserver) mediaObserver.disconnect();
    const activeVideo = getVideo();
    if (activeVideo) startFrameSync(activeVideo);
    // requestVideoFrameCallback drives visible subtitles. 200ms heartbeat is
    // only for player state, media swaps, retries, and progress UI.
    tickTimer = setInterval(() => tick(), 200);
    healthTimer = setInterval(() => { updateActiveClass(); pump(); }, 1000);
  }
  document.addEventListener('pointerover', (event) => {
    if (isYtPage()) return;
    const v = event.target && (event.target.tagName === 'VIDEO' ? event.target : event.target.closest && event.target.closest('video'));
    if (v && v !== S.video) { S.video = v; syncVid(); startFrameSync(v); startMediaLoops(); }
  }, true);
  document.addEventListener('play', (event) => {
    if (event.target && event.target.tagName === 'VIDEO') {
      startFrameSync(event.target);
      if (!isYtPage()) {
        S.video = event.target;
        syncVid();
        startFrameSync(event.target);
        startMediaLoops();
      } else {
        syncVid();
      }
      // Select the event's video before checking the AI gate; generic multi-video
      // pages may otherwise still point at a previous connected media element.
      handleAiMediaPlay(event.target);
    }
  }, true);
  document.addEventListener('loadedmetadata', (event) => {
    if (event.target && event.target.tagName === 'VIDEO' && !isYtPage()) {
      S.video = event.target;
      syncVid();
      startFrameSync(event.target);
      startMediaLoops();
    }
  }, true);
  window.addEventListener('pagehide', () => { if (!isYtPage() && S.cues.length) saveTranscript(); });

  /* ------------------------------ شروع ------------------------------ */
  loadAll().then(() => {
    settingsReady = true;
    syncVid();
    if (getVideo()) startMediaLoops();
    else {
      // در صفحات بدون ویدیو، به‌جای polling دائمی DOM فقط هنگام تغییر ساختار بررسی می‌کنیم.
      mediaObserver = new MutationObserver(() => {
        if (getVideo()) startMediaLoops();
      });
      if (document.documentElement) mediaObserver.observe(document.documentElement, { childList: true, subtree: true });
    }
  });
})();
