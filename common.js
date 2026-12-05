// کدهای مشترک بین content script، background، popup و صفحه لغات.
/* eslint-disable no-var */
var YTS_DEFAULTS = {
  enabled: true,
  tl: 'fa',            // زبان مقصد
  mode: 'both',        // both | tr | orig
  fontSize: 24,
  trSize: 22,
  bgOpacity: 0.55,
  bottom: 90,
  pauseOnClick: true,  // با کلیک روی لغت ویدیو متوقف شود
  autoPause: false,    // توقف در پایان هر جمله (تمرین)
  blurTr: false,       // محو کردن ترجمه تا موس رویش برود
  cloze: false,        // پنهان کردن لغات ذخیره‌شده (تمرین یادآوری)
  highlightSaved: true,
  prefetchAll: true,   // ترجمه کل ویدیو از همان ابتدا
  srcLang: 'track',    // track = از خود زیرنویس | en = همیشه انگلیسی
  translationEngine: 'google', // google | ai
  translationQuality: 'balanced',  // balanced = خودبازبینی درون‌درخواستی؛ deep = بازبینی مستقل دوم
  aiLiveMode: true, // ابتدا 100 کپشن ترجمه و اعتبارسنجی می‌شود؛ سپس ترجمه بلوک‌های بعدی در پس‌زمینه ادامه می‌یابد
  translationDomain: 'auto',
  translationCollection: '',
  translationCourse: '',
  translationPeriod: '',
  translationFocus: '',
  translationGlossary: '',
};

var YTS_LANGS = [
  ['fa', 'فارسی'], ['en', 'انگلیسی'], ['ar', 'عربی'], ['tr', 'ترکی'], ['ur', 'اردو'],
  ['de', 'آلمانی'], ['fr', 'فرانسوی'], ['es', 'اسپانیایی'], ['it', 'ایتالیایی'],
  ['ru', 'روسی'], ['zh-CN', 'چینی'], ['ja', 'ژاپنی'], ['ko', 'کره‌ای'], ['hi', 'هندی'],
  ['pt', 'پرتغالی'], ['nl', 'هلندی'], ['sv', 'سوئدی'], ['pl', 'لهستانی'], ['uk', 'اوکراینی'],
];

var YTS_RTL = new Set(['fa', 'ar', 'he', 'ur', 'ps', 'sd', 'ug', 'yi', 'ckb', 'iw']);

var YTS_POS = {
  noun: 'اسم', verb: 'فعل', adjective: 'صفت', adverb: 'قید', preposition: 'حرف اضافه',
  pronoun: 'ضمیر', conjunction: 'حرف ربط', interjection: 'صوت', article: 'حرف تعریف',
  determiner: 'تعیین‌کننده', exclamation: 'شبه‌جمله', abbreviation: 'مخفف', particle: 'ادات',
  auxiliary: 'فعل کمکی', numeral: 'عدد', prefix: 'پیشوند', suffix: 'پسوند',
};

// جعبه‌های لایتنر (روز)
var YTS_BOX_DAYS = [0, 1, 3, 7, 14, 30, 60];

function ytsVocabKey(lang, word) {
  return (lang || 'auto') + ':' + String(word).trim().toLowerCase();
}

// grade: 0 = نمی‌دانستم، 1 = سخت بود، 2 = می‌دانستم
function ytsGrade(it, grade, now) {
  now = now || Date.now();
  it.reps = (it.reps || 0) + 1;
  if (grade === 0) {
    it.box = 0;
    it.lapses = (it.lapses || 0) + 1;
    it.due = now + 10 * 60e3;
  } else if (grade === 1) {
    it.box = Math.max(1, it.box || 0);
    it.due = now + YTS_BOX_DAYS[it.box] * 864e5 * 0.5;
  } else {
    it.box = Math.min(6, (it.box || 0) + 1);
    it.due = now + YTS_BOX_DAYS[it.box] * 864e5;
  }
  return it;
}

function ytsDecode(s) {
  const m = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  let prev, n = 0;
  do {
    prev = s;
    s = s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (x, e) => {
      if (e[0] === '#') {
        try {
          const c = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
          return String.fromCodePoint(c);
        } catch (err) { return x; }
      }
      const r = m[e.toLowerCase()];
      return r === undefined ? x : r;
    });
  } while (s !== prev && ++n < 2);
  return s;
}

// زیرنویس خودکار (ASR) کلمه‌به‌کلمه است؛ به جمله‌های کوتاه و بدون هم‌پوشانی گروه‌بندی می‌کنیم.
function ytsGroupWords(words) {
  const cues = [];
  let cur = null;
  const flush = () => { if (cur) { cues.push(cur); cur = null; } };
  for (const w of words) {
    if (cur && (w.t - cur.lastT > 1.2 || cur.n >= 12 || (cur.n >= 4 && /[.!?؟。！？]$/.test(cur.lastW)))) flush();
    if (!cur) cur = { start: w.t, parts: [], lastT: w.t, n: 0, lastW: '' };
    cur.parts.push(w.w);
    cur.n++;
    cur.lastT = w.t;
    cur.lastW = w.w;
  }
  flush();
  return cues.map((c, i) => {
    const next = cues[i + 1];
    const end = Math.min(next ? next.start : Infinity, c.lastT + 2.2);
    return { start: c.start, end: Math.max(end, c.start + 0.8), text: c.parts.join(' ').replace(/\s+/g, ' ').trim() };
  });
}

// خروجی: [{start,end,text}] مرتب‌شده بر اساس شروع
function ytsParseCaptions(raw, asr) {
  raw = (raw || '').trim();
  if (!raw) return [];
  const items = [];
  const words = [];
  if (raw[0] === '{') {
    let j;
    try { j = JSON.parse(raw); } catch (e) { return []; }
    for (const ev of j.events || []) {
      if (!ev.segs) continue;
      const st = ev.tStartMs || 0;
      if (asr) {
        for (const sg of ev.segs) {
          const w = (sg.utf8 || '').replace(/\s+/g, ' ').trim();
          if (w) words.push({ t: (st + (sg.tOffsetMs || 0)) / 1000, w });
        }
      } else {
        const text = ev.segs.map((s) => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
        if (text) items.push({ start: st / 1000, end: (st + (ev.dDurationMs || 2000)) / 1000, text });
      }
    }
  } else if (raw[0] === '<') {
    const re = /<(p|text)\b([^>]*)>([\s\S]*?)<\/\1>/g;
    let m;
    const attr = (attrs, n) => {
      const r = new RegExp('\\b' + n + '="([^"]*)"').exec(attrs);
      return r ? parseFloat(r[1]) : null;
    };
    while ((m = re.exec(raw))) {
      let start, dur;
      if (m[1] === 'p') {
        const t = attr(m[2], 't'), d = attr(m[2], 'd');
        start = (t == null ? 0 : t) / 1000;
        dur = (d == null ? 2000 : d) / 1000;
      } else {
        start = attr(m[2], 'start') || 0;
        dur = attr(m[2], 'dur') || 2;
      }
      const inner = m[3];
      if (asr && /<s\b/.test(inner)) {
        const sr = /<s\b([^>]*)>([\s\S]*?)<\/s>/g;
        let sm;
        while ((sm = sr.exec(inner))) {
          const off = attr(sm[1], 't') || 0;
          const w = ytsDecode(sm[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
          if (w) words.push({ t: start + off / 1000, w });
        }
      } else {
        const text = ytsDecode(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
        if (text) items.push({ start, end: start + dur, text });
      }
    }
  }
  let out = items;
  if (asr && words.length) out = ytsGroupWords(words);
  out.sort((a, b) => a.start - b.start);
  // حذف تکراری‌های پشت‌سرهم
  return out.filter((c, i) => !(i && out[i - 1].text === c.text && c.start - out[i - 1].end < 0.3));
}

if (typeof module !== 'undefined') {
  module.exports = { ytsParseCaptions, ytsGroupWords, ytsGrade, ytsDecode, ytsVocabKey, YTS_DEFAULTS };
}
