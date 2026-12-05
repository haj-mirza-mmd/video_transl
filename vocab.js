(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const h = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  let vocab = {};
  const all = () => Object.values(vocab);
  const save = () => chrome.storage.local.set({ vocab });

  const speak = (text, lang) => {
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang && lang !== 'auto' ? lang : 'en-US';
      u.rate = 0.9;
      speechSynthesis.speak(u);
    } catch (e) {}
  };
  const fmtTime = (s) => {
    s = s || 0;
    const m = Math.floor(s / 60), r = s % 60;
    return m + ':' + String(r).padStart(2, '0');
  };
  const link = (it) => (it.url || (it.vid ? `https://www.youtube.com/watch?v=${it.vid}` : '')) + (it.url && /youtube\.com\/watch/.test(it.url) ? `&t=${Math.max(0, (it.time || 0) - 2)}s` : '');
  const level = (it) => ((it.box || 0) >= 5 ? 'm' : (it.reps || 0) === 0 ? 'n' : 'l');
  const levelName = { m: 'یادگرفته‌شده', n: 'جدید', l: 'در حال یادگیری' };

  // جمله را با لغت هایلایت‌شده می‌سازد (بدون innerHTML)
  function ctxNode(it, cls) {
    const el = h('div', cls || 'ctx');
    const text = it.context || '';
    const i = text.toLowerCase().indexOf(String(it.word).toLowerCase());
    if (i < 0) { el.textContent = text; return el; }
    el.append(
      document.createTextNode(text.slice(0, i)),
      h('mark', null, text.slice(i, i + it.word.length)),
      document.createTextNode(text.slice(i + it.word.length))
    );
    return el;
  }

  /* ---------------- تب‌ها ---------------- */
  document.querySelectorAll('nav button').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b));
      document.querySelectorAll('main > section').forEach((s) => (s.hidden = s.id !== 'tab-' + b.dataset.tab));
      if (b.dataset.tab === 'review') initReview();
      if (b.dataset.tab === 'quiz') initQuiz();
    };
  });

  function stats() {
    const now = Date.now();
    $('#sTotal').textContent = all().length;
    $('#sDue').textContent = all().filter((v) => (v.due || 0) <= now).length;
    $('#sMastered').textContent = all().filter((v) => (v.box || 0) >= 5).length;
  }

  /* ---------------- فهرست ---------------- */
  function renderList() {
    const q = $('#q').value.trim().toLowerCase();
    const f = $('#flt').value, s = $('#srt').value, now = Date.now();
    let items = all().filter((it) => {
      if (q && !(`${it.word} ${it.translation} ${it.context || ''}`.toLowerCase().includes(q))) return false;
      if (f === 'due') return (it.due || 0) <= now;
      if (f === 'new') return level(it) === 'n';
      if (f === 'learning') return level(it) === 'l';
      if (f === 'mastered') return level(it) === 'm';
      return true;
    });
    items.sort((a, b) =>
      s === 'old' ? a.added - b.added :
      s === 'alpha' ? a.word.localeCompare(b.word) :
      s === 'box' ? (a.box || 0) - (b.box || 0) : b.added - a.added);
    const box = $('#list');
    box.textContent = '';
    if (!items.length) {
      box.appendChild(h('div', 'empty', all().length ? 'موردی پیدا نشد.' : 'هنوز لغتی ذخیره نکرده‌اید. در یک ویدیوی پشتیبانی‌شده روی لغت‌های زیرنویس کلیک کنید و «☆ ذخیره» را بزنید.'));
      return;
    }
    for (const it of items) {
      const row = h('div', 'item');
      const left = h('div');
      left.append(h('span', 'w', it.word), document.createTextNode(' '), h('span', 'tr', it.translation));
      if (it.translit) left.append(document.createTextNode(' '), h('span', 'meta', '/' + it.translit + '/'));
      const side = h('div', 'side');
      const sp = h('button', 'ic', '🔊'); sp.onclick = () => speak(it.word, it.lang);
      const del = h('button', 'ic', '🗑'); del.title = 'حذف';
      del.onclick = () => { delete vocab[it.key]; save(); };
      side.append(h('span', 'badge ' + (level(it) === 'm' ? 'm' : (it.due || 0) <= now ? 'd' : ''), levelName[level(it)]), sp, del);
      row.append(left, side);
      if (it.context) row.appendChild(ctxNode(it));
      const meta = h('div', 'meta');
      meta.append(document.createTextNode((it.pos ? it.pos + ' · ' : '') + new Date(it.added).toLocaleDateString('fa-IR') + ' · '));
      if (link(it)) {
        const a = h('a', null, `${(it.title || 'ویدیو').slice(0, 50)} (${fmtTime(it.time)})`);
        a.href = link(it); a.target = '_blank'; a.rel = 'noopener';
        meta.appendChild(a);
      }
      row.appendChild(meta);
      box.appendChild(row);
    }
  }
  ['q', 'flt', 'srt'].forEach((id) => ($('#' + id).oninput = renderList));

  /* ---------------- مرور (فلش‌کارت) ---------------- */
  let deck = [], di = 0, flipped = false;
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  function initReview() {
    $('#rvStart').hidden = false; $('#rvCard').hidden = true;
    const due = all().filter((v) => (v.due || 0) <= Date.now()).length;
    $('#rvInfo').textContent = all().length
      ? `${due} کارت موعد مرور دارید. مرور منظم، لغات را به حافظه بلندمدت می‌برد (۱، ۳، ۷، ۱۴، ۳۰ و ۶۰ روز).`
      : 'ابتدا چند لغت ذخیره کنید.';
    $('#rvDue').disabled = !due;
    $('#rvAll').disabled = !all().length;
  }
  function startReview(onlyDue) {
    const now = Date.now();
    deck = shuffle(all().filter((v) => !onlyDue || (v.due || 0) <= now));
    if (!deck.length) return;
    di = 0;
    $('#rvStart').hidden = true; $('#rvCard').hidden = false;
    showCard();
  }
  function showCard() {
    if (di >= deck.length) {
      $('#rvCard').hidden = true; $('#rvStart').hidden = false;
      $('#rvInfo').textContent = '🎉 مرور تمام شد! آفرین.';
      stats(); return;
    }
    const it = deck[di];
    flipped = false;
    $('#rvBar').style.width = (di / deck.length) * 100 + '%';
    $('#cWord').textContent = it.word;
    const ctx = ctxNode(it, 'ctx');
    $('#cCtx').replaceWith(Object.assign(ctx, { id: 'cCtx' }));
    const back = $('#cBack');
    back.textContent = ''; back.hidden = true;
    back.append(h('div', 'main', it.translation));
    if (it.translit) back.append(h('div', 'alt', '/' + it.translit + '/'));
    if (it.alt && it.alt.length) back.append(h('div', 'alt', it.alt.join('، ')));
    if (it.contextTr) back.append(h('div', 'ctr', it.contextTr));
    if (link(it)) {
      const a = h('a', null, 'دیدن این جمله در ویدیو ↗');
      a.href = link(it); a.target = '_blank'; a.rel = 'noopener';
      const w = h('div', 'ctr'); w.appendChild(a); back.append(w);
    }
    $('#cFlip').hidden = false; $('#cGrades').hidden = true;
    speak(it.word, it.lang);
  }
  function flip() {
    if (flipped || !deck[di]) return;
    flipped = true;
    $('#cBack').hidden = false; $('#cFlip').hidden = true; $('#cGrades').hidden = false;
  }
  function grade(g) {
    if (!flipped) return;
    const it = deck[di];
    ytsGrade(vocab[it.key] || it, g);
    save();
    if (g === 0) deck.push(it); // کارت اشتباه دوباره در همین جلسه می‌آید
    di++;
    showCard();
  }
  $('#rvDue').onclick = () => startReview(true);
  $('#rvAll').onclick = () => startReview(false);
  $('#cFlip').onclick = flip;
  $('#cSpeak').onclick = () => deck[di] && speak(deck[di].word, deck[di].lang);
  document.querySelectorAll('#cGrades button').forEach((b) => (b.onclick = () => grade(+b.dataset.g)));
  document.addEventListener('keydown', (e) => {
    if ($('#rvCard').hidden || $('#tab-review').hidden) return;
    if (e.code === 'Space') { e.preventDefault(); flip(); }
    else if (e.key === '1') grade(0);
    else if (e.key === '2') grade(1);
    else if (e.key === '3') grade(2);
  });

  /* ---------------- آزمون ---------------- */
  let quiz = [], qi = 0, score = 0;
  function initQuiz() {
    $('#qzStart').hidden = false; $('#qzBody').hidden = true; $('#qzEnd').hidden = true;
    const n = all().length;
    $('#qzInfo').textContent = n >= 4 ? 'سؤال‌ها از لغات ذخیره‌شده‌ی شما ساخته می‌شود (معنی ↔ لغت).' : 'برای آزمون حداقل ۴ لغت لازم است.';
    $('#qzGo').disabled = n < 4;
  }
  function startQuiz() {
    const pool = shuffle(all().slice());
    quiz = pool.slice(0, 10).map((it) => {
      const dir = Math.random() < 0.5 ? 'w2m' : 'm2w';
      const others = shuffle(pool.filter((x) => x.key !== it.key && x.translation !== it.translation)).slice(0, 3);
      const opts = shuffle([it, ...others]).map((x) => ({ it: x, text: dir === 'w2m' ? x.translation : x.word }));
      return { it, dir, opts };
    });
    qi = 0; score = 0;
    $('#qzStart').hidden = true; $('#qzEnd').hidden = true; $('#qzBody').hidden = false;
    showQ();
  }
  function showQ() {
    if (qi >= quiz.length) {
      $('#qzBody').hidden = true;
      const end = $('#qzEnd');
      end.hidden = false; end.textContent = '';
      end.append(h('h2', null, `نتیجه: ${score} از ${quiz.length}`));
      const b = h('button', 'btn', 'آزمون دوباره'); b.onclick = startQuiz;
      end.appendChild(b);
      stats(); return;
    }
    const q = quiz[qi];
    $('#qzBar').style.width = (qi / quiz.length) * 100 + '%';
    $('#qzQ').textContent = q.dir === 'w2m' ? q.it.word : q.it.translation;
    $('#qzQ').style.direction = q.dir === 'w2m' ? 'ltr' : 'rtl';
    $('#qzSpeak').hidden = q.dir !== 'w2m';
    $('#qzNext').hidden = true;
    const box = $('#qzOpts');
    box.textContent = '';
    for (const o of q.opts) {
      const b = h('button', null, o.text);
      b.dir = q.dir === 'w2m' ? 'rtl' : 'ltr';
      b.onclick = () => {
        const ok = o.it.key === q.it.key;
        box.querySelectorAll('button').forEach((x, i) => {
          x.disabled = true;
          if (q.opts[i].it.key === q.it.key) x.classList.add('ok');
        });
        if (!ok) b.classList.add('no'); else score++;
        ytsGrade(vocab[q.it.key] || q.it, ok ? 2 : 0);
        save();
        $('#qzNext').hidden = false;
      };
      box.appendChild(b);
    }
    if (q.dir === 'w2m') speak(q.it.word, q.it.lang);
  }
  $('#qzGo').onclick = startQuiz;
  $('#qzNextBtn').onclick = () => { qi++; showQ(); };
  $('#qzSpeak').onclick = () => quiz[qi] && speak(quiz[qi].it.word, quiz[qi].it.lang);

  /* ---------------- خروجی / ورودی ---------------- */
  function download(name, text, type) {
    const blob = new Blob(['﻿' + text], { type: type + ';charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const csvCell = (s) => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
  $('#exJson').onclick = () => download('youtube-vocab.json', JSON.stringify(vocab, null, 2), 'application/json');
  $('#exCsv').onclick = () => {
    const rows = [['word', 'translation', 'pos', 'context', 'context_translation', 'lang', 'video', 'level']];
    all().forEach((it) => rows.push([it.word, it.translation, it.pos, it.context, it.contextTr, it.lang, link(it), it.box || 0]));
    download('youtube-vocab.csv', rows.map((r) => r.map(csvCell).join(',')).join('\r\n'), 'text/csv');
  };
  $('#exAnki').onclick = () => {
    const clean = (s) => String(s || '').replace(/[\t\r\n]+/g, ' ');
    const lines = all().map((it) =>
      [it.word, `${clean(it.translation)}<br><small>${clean(it.context)}<br>${clean(it.contextTr)}</small>`].join('\t'));
    download('youtube-vocab-anki.txt', lines.join('\n'), 'text/plain');
  };
  $('#imp').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse((await f.text()).replace(/^﻿/, ''));
      let n = 0;
      for (const [k, v] of Object.entries(data)) {
        if (v && v.word && v.translation && !vocab[k]) { vocab[k] = v; n++; }
      }
      await save();
      alert(`${n} لغت جدید وارد شد.`);
    } catch (err) { alert('فایل معتبر نیست.'); }
    e.target.value = '';
  };
  $('#clear').onclick = () => {
    if (confirm('همه لغات حذف شوند؟ این کار قابل بازگشت نیست.')) { vocab = {}; save(); }
  };

  /* ---------------- شروع ---------------- */
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.vocab) {
      vocab = ch.vocab.newValue || {};
      stats();
      if (!$('#tab-list').hidden) renderList();
    }
  });
  chrome.storage.local.get('vocab').then((o) => {
    vocab = o.vocab || {};
    stats(); renderList();
  });
})();
