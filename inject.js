// اجرا در "دنیای اصلی" صفحه (MAIN world) — قبل از ساخته‌شدن پلیر یوتیوب.
// کار: شنود درخواست‌های timedtext خود پلیر (که توکن‌های لازم را دارد) و دادن اطلاعات ترک‌ها.
(() => {
  'use strict';
  if (window.__ytsubInjected) return;
  window.__ytsubInjected = true;

  const isTT = (u) => typeof u === 'string' && u.indexOf('/api/timedtext') !== -1;
  const post = (type, payload) =>
    window.postMessage(Object.assign({ source: 'YTSUB_PAGE', type }, payload), '*');

  // --- hook fetch ---
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    let url = '';
    try {
      const a = args[0];
      url = typeof a === 'string' ? a : (a && a.url) || '';
    } catch (e) {}
    const p = origFetch.apply(this, args);
    if (!isTT(url)) return p;
    return p.then((r) => {
      try {
        r.clone().text().then((t) => post('timedtext', { url: r.url || url, text: t })).catch(() => {});
      } catch (e) {}
      return r;
    });
  };

  // --- hook XHR ---
  const oOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try {
      const u = String(url);
      if (isTT(u)) {
        this.addEventListener('load', () => {
          try {
            const rt = this.responseType;
            if (rt === '' || rt === 'text') post('timedtext', { url: u, text: this.responseText });
          } catch (e) {}
        });
      }
    } catch (e) {}
    return oOpen.call(this, method, url, ...rest);
  };

  // --- درخواست‌های content script ---
  window.addEventListener('message', async (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'YTSUB_CS') return;
    const d = e.data;
    if (d.type === 'getInfo') {
      let info = {};
      try {
        const pl = document.getElementById('movie_player');
        const pr = (pl && pl.getPlayerResponse && pl.getPlayerResponse()) || window.ytInitialPlayerResponse || {};
        const tracks =
          (pr.captions &&
            pr.captions.playerCaptionsTracklistRenderer &&
            pr.captions.playerCaptionsTracklistRenderer.captionTracks) || [];
        info = {
          videoId: pr.videoDetails && pr.videoDetails.videoId,
          title: pr.videoDetails && pr.videoDetails.title,
          tracks: tracks.map((t) => ({
            lang: t.languageCode,
            kind: t.kind || '',
            url: t.baseUrl,
          })),
        };
      } catch (err) {}
      post('info', { info });
    } else if (d.type === 'fetchTrack') {
      try {
        const url = d.url + (d.url.indexOf('fmt=') === -1 ? '&fmt=json3' : '');
        const r = await origFetch(url, { credentials: 'include' });
        const t = await r.text();
        post('track', { url, text: t });
      } catch (err) {
        post('track', { url: d.url, text: '' });
      }
    }
  });
})();
