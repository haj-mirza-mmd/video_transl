(async () => {
  const $ = (s) => document.getElementById(s);
  const s = Object.assign({}, YTS_DEFAULTS, await chrome.storage.sync.get(YTS_DEFAULTS));

  // زبان‌ها
  const sel = $('tl');
  for (const [code, name] of YTS_LANGS) {
    const o = document.createElement('option');
    o.value = code; o.textContent = name;
    sel.appendChild(o);
  }

  const bools = ['aiLiveMode', 'prefetchAll', 'enabled', 'pauseOnClick', 'autoPause', 'blurTr', 'highlightSaved', 'cloze'];
  const nums = { fontSize: 'fsO', trSize: 'trO', bgOpacity: 'bgO', bottom: 'btO' };

  sel.value = s.tl;
  $('mode').value = s.mode;
  $('srcLang').value = s.srcLang;
  ['translationEngine','translationQuality','translationDomain','translationCollection','translationCourse','translationPeriod','translationFocus','translationGlossary'].forEach((k) => { if ($(k)) $(k).value = s[k] ?? YTS_DEFAULTS[k]; });
  bools.forEach((k) => ($(k).checked = !!s[k]));
  Object.entries(nums).forEach(([k, o]) => { $(k).value = s[k]; $(o).textContent = s[k]; });

  const save = (patch) => chrome.storage.sync.set(patch);
  sel.onchange = () => { save({ tl: sel.value }); updateTranslationNote(); };
  $('srcLang').onchange = () => save({ srcLang: $('srcLang').value });
  ['translationEngine','translationQuality','translationDomain'].forEach((k) => { $(k).onchange = () => { save({ [k]: $(k).value }); updateTranslationNote(); }; });
  ['translationCollection','translationCourse','translationPeriod','translationFocus','translationGlossary'].forEach((k) => { $(k).onchange = () => save({ [k]: $(k).value.trim() }); });
  function updateTranslationNote() {
    const ai = $('translationEngine').value === 'ai';
    $('translationNote').textContent = ai
      ? ($('aiLiveMode').checked
        ? ($('translationQuality').value === 'deep'
          ? 'حالت زنده مرحله‌ای: ابتدا ۱۰۰ کپشن اول در قالب یک یا چند قطعه SRT پیوسته ترجمه و بازبینی مستقل می‌شود. پس از تأیید کامل، پخش آماده شروع است و بلوک‌های ۱۰۰تایی بعدی در پس‌زمینه و به‌ترتیب ترجمه می‌شوند.'
          : 'حالت زنده مرحله‌ای پیشنهادی: ابتدا ۱۰۰ کپشن اول در یک سند SRT واحد ترجمه می‌شود (در صورت محدودیت ظرفیت مدل، فقط به بخش‌های پیوسته تقسیم می‌شود). پس از دریافت کامل و اعتبارسنجی، می‌توانی ویدیو را شروع کنی؛ بلوک‌های بعدی در پس‌زمینه ترجمه می‌شوند. اگر پخش به کپشن ترجمه‌نشده برسد، برای جلوگیری از جاافتادن ترجمه مکث می‌کند.')
        : ($('translationQuality').value === 'deep'
          ? 'حالت سند کامل: کل زیرنویس به‌صورت یک سند SRT ترجمه می‌شود و یک بازبینی مستقل دوم می‌گیرد؛ برای ویدیوهای بلند کندتر است.'
          : 'حالت سند کامل: کل زیرنویس در یک عملیات ترجمه می‌شود؛ فقط اگر از سقف ظرفیت مدل عبور کند، به بخش‌های بزرگ و پیوسته تقسیم می‌شود.'))
      : 'Google Translate سریع‌ترین گزینه است. موتور هوش مصنوعی فایل کامل زیرنویس را یکپارچه ترجمه می‌کند، اما سرعت به مدل، طول ویدیو و محدودیت خروجی آن وابسته است.';
    if (ai && $('tl').value === 'fa') {
      $('translationNote').textContent += ' Gemini Nano در Prompt API فعلی Chrome خروجی فارسی را در فهرست زبان‌های پشتیبانی‌شده ندارد؛ برای فارسی از Gemini API، ChatGPT، DeepSeek، Groq، OpenRouter یا مدل محلی سازگار استفاده کنید.';
    }
  }
  updateTranslationNote();
  $('openAiConfig').onclick = () => chrome.runtime.sendMessage({ type: 'openStudy' });

  $('mode').onchange = () => save({ mode: $('mode').value });
  bools.forEach((k) => ($(k).onchange = () => { save({ [k]: $(k).checked }); if (k === 'aiLiveMode') updateTranslationNote(); }));
  Object.entries(nums).forEach(([k, o]) => {
    $(k).oninput = () => { $(o).textContent = $(k).value; save({ [k]: parseFloat($(k).value) }); };
  });
  const universalButton = $('universalMedia');
  const universalStatus = $('universalStatus');
  let universalGranted = false;
  async function refreshUniversalStatus() {
    const status = await chrome.runtime.sendMessage({ type: 'universalMediaStatus' }).catch(() => null);
    const granted = !!(status && status.granted);
    universalGranted = granted;
    universalButton.textContent = granted ? '✓ پشتیبانی همه سایت‌ها فعال است (برای غیرفعال‌سازی کلیک کنید)' : '🌐 فعال‌سازی روی همه سایت‌ها و MIT OCW';
    universalButton.style.background = granted ? '#188038' : '#37474f';
    universalStatus.textContent = granted
      ? 'ویدیوهای HTML5 و پلیرهای سازگار در صفحات و فریم‌های باز و بعدی پایش می‌شوند.'
      : 'مجوز HTTP و HTTPS فقط با کلیک شما درخواست می‌شود؛ برای حذف اسکریپت از تب‌های قبلاً باز، آن تب‌ها را Reload کنید.';
  }
  universalButton.onclick = async () => {
    if (universalGranted) {
      await chrome.runtime.sendMessage({ type: 'unregisterUniversalMedia' }).catch(() => null);
      await chrome.permissions.remove({ origins: ['http://*/*', 'https://*/*'] }).catch(() => false);
    } else {
      // Must be called directly from the click gesture, before awaiting any other API.
      const granted = await chrome.permissions.request({ origins: ['http://*/*', 'https://*/*'] });
      if (granted) {
        const result = await chrome.runtime.sendMessage({ type: 'registerUniversalMedia' }).catch(() => null);
        universalStatus.textContent = result && result.ok ? `${result.message} (${result.injected} تب باز)` : (result && result.error || 'ثبت اسکریپت عمومی ناموفق بود.');
      } else universalStatus.textContent = 'مجوز همه سایت‌ها صادر نشد؛ قابلیت عمومی فعال نشد.';
    }
    await refreshUniversalStatus();
  };
  refreshUniversalStatus();

  $('openStudy').onclick = () => chrome.runtime.sendMessage({ type: 'openStudy' });
  $('openVocab').onclick = () => chrome.runtime.openOptionsPage();

  // آمار
  const { vocab = {} } = await chrome.storage.local.get('vocab');
  const all = Object.values(vocab);
  const now = Date.now();
  $('stTotal').textContent = all.length;
  $('stDue').textContent = all.filter((v) => (v.due || 0) <= now).length;
  $('stMastered').textContent = all.filter((v) => (v.box || 0) >= 5).length;
})();
