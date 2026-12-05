// Service worker: ترجمه با اندپوینت رایگان و بدون کلید گوگل ترنسلیت (client=gtx)
importScripts('common.js');

const HOSTS = ['translate.googleapis.com', 'translate.google.com'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- صف با محدودیت همزمانی (برای جلوگیری از بلاک شدن) ----
let active = 0;
const waiting = [];
function schedule(fn) {
  return new Promise((resolve, reject) => {
    waiting.push({ fn, resolve, reject });
    drain();
  });
}
function drain() {
  while (active < 3 && waiting.length) {
    const j = waiting.shift();
    active++;
    j.fn().then(j.resolve, j.reject).finally(() => {
      active--;
      setTimeout(drain, 90);
    });
  }
}

// ---- فراخوانی گوگل با تلاش مجدد و تعویض هاست ----
async function gt(sl, tl, dts, q) {
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    const host = HOSTS[attempt % HOSTS.length];
    try {
      const base =
        `https://${host}/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}` +
        `&dj=1&ie=UTF-8&oe=UTF-8${dts.map((d) => '&dt=' + d).join('')}`;
      const enc = encodeURIComponent(q);
      let r;
      if (base.length + enc.length < 6500) {
        r = await fetch(base + '&q=' + enc, { credentials: 'omit' });
      } else {
        r = await fetch(base, {
          method: 'POST',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: 'q=' + enc,
        });
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      lastErr = e;
      await sleep(350 * Math.pow(2, attempt));
    }
  }
  throw lastErr || new Error('translate failed');
}

const strip = (s) => String(s || '').replace(/<[^>]+>/g, '');

async function doTranslate({ q, sl, tl }) {
  const data = await gt(sl || 'auto', tl, ['t'], q);
  const text = (data.sentences || []).map((s) => s.trans || '').join('');
  return { ok: true, text, src: data.src };
}

const lookupCache = new Map();
async function doLookup({ q, sl, tl, phrase }) {
  const ck = `${sl}|${tl}|${q}`;
  if (lookupCache.has(ck)) return lookupCache.get(ck);
  const dts = phrase ? ['t', 'rm'] : ['t', 'bd', 'md', 'rm', 'ex'];
  const data = await gt(sl || 'auto', tl, dts, q);
  const sentences = data.sentences || [];
  const out = {
    ok: true,
    word: q,
    src: data.src,
    translation: sentences.map((s) => s.trans || '').join('').trim(),
    translit: (sentences.find((s) => s.src_translit) || {}).src_translit || '',
    dict: (data.dict || []).map((d) => ({ pos: d.pos, terms: (d.terms || []).slice(0, 7) })),
    defs: [],
    examples: [],
  };
  for (const d of data.definitions || []) {
    for (const e of (d.entry || []).slice(0, 2)) {
      out.defs.push({ pos: d.pos, gloss: strip(e.gloss), example: strip(e.example) });
    }
  }
  out.defs = out.defs.slice(0, 3);
  const ex = (data.examples && data.examples.example) || [];
  out.examples = ex.slice(0, 2).map((e) => strip(e.text));
  if (lookupCache.size > 500) lookupCache.clear();
  lookupCache.set(ck, out);
  return out;
}

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  if (!msg || sender.id !== chrome.runtime.id) return;
  if (msg.type === 'translate') {
    schedule(() => doTranslate(msg)).then(send, (e) => send({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === 'fetchCaptionResource') {
    fetchCaptionResource(msg.url).then(send, (e) => send({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (msg.type === 'registerUniversalMedia') {
    registerUniversalMedia().then(send, (e) => send({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (msg.type === 'unregisterUniversalMedia') {
    unregisterUniversalMedia().then(send, (e) => send({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (msg.type === 'universalMediaStatus') {
    chrome.permissions.contains({ origins: ['http://*/*', 'https://*/*'] }).then((granted) => send({ ok: true, granted }));
    return true;
  }
  if (msg.type === 'openStudy') {
    const u = chrome.runtime.getURL('study.html') + (msg.vid ? '?v=' + encodeURIComponent(msg.vid) : '');
    chrome.tabs.create({ url: u });
    send({ ok: true });
    return;
  }
  if (msg.type === 'lookup') {
    schedule(() => doLookup(msg)).then(send, (e) => send({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === 'webAIConnect') {
    openWebAITab(msg.provider).then(send, (e) => send({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'webAIStatus') {
    webAIStatus(msg.provider).then(send, (e) => send({ provider: msg.provider, state: 'error', message: e.message }));
    return true;
  }
  if (msg.type === 'webAIStatusAll') {
    // Passive overview only: do not probe/type into five provider composers every 10 seconds.
    Promise.all(Object.keys(WEB_AI_SITES).map(webAITabOverview)).then((items) => send({ ok: true, items }), (e) => send({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'webAIDispatch') {
    webAIDispatch(msg).then(send, (e) => send({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'webAIRequest') {
    webAIRequest(msg).then(send, (e) => send({ ok: false, fatal: false, error: e.message }));
    return true;
  }
  if (msg.type === 'YT_WEB_AI_V10_CDP') {
    handleWebAiCdpMessage(msg, sender).then(send, (error) => send({ ok: false, error: error.message || String(error) }));
    return true;
  }
  if (msg.type === 'webAICancel') {
    (async () => {
      const status = await webAIStatus(msg.provider);
      if (status.tabId) await chrome.tabs.sendMessage(status.tabId, { type: 'YT_WEB_AI_V10_CANCEL', requestId: msg.requestId }).catch(() => {});
      send({ ok: true });
    })().catch(() => send({ ok: false }));
    return true;
  }
});

// ---- نشست‌های وبِ هوش مصنوعی: هر ارائه‌دهنده یک تب مستقل در پروفایل فعلی Chrome دارد ----
const WEB_AI_SITES = {
  chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com/', origin: 'https://chatgpt.com', hosts: ['chatgpt.com', 'www.chatgpt.com', 'chat.openai.com'], permissionOrigins: ['https://chatgpt.com/*', 'https://chat.openai.com/*', 'https://www.chatgpt.com/*'] },
  deepseek: { name: 'DeepSeek', url: 'https://chat.deepseek.com/', origin: 'https://chat.deepseek.com', hosts: ['chat.deepseek.com'], permissionOrigins: ['https://chat.deepseek.com/*'] },
  geminiWeb: { name: 'Gemini', url: 'https://gemini.google.com/app', origin: 'https://gemini.google.com', hosts: ['gemini.google.com'], permissionOrigins: ['https://gemini.google.com/*'] },
  claude: { name: 'Claude', url: 'https://claude.ai/new', origin: 'https://claude.ai', hosts: ['claude.ai', 'www.claude.ai'], permissionOrigins: ['https://claude.ai/*', 'https://www.claude.ai/*'] },
  perplexity: { name: 'Perplexity', url: 'https://www.perplexity.ai/', origin: 'https://www.perplexity.ai', hosts: ['www.perplexity.ai', 'perplexity.ai'], permissionOrigins: ['https://www.perplexity.ai/*', 'https://perplexity.ai/*'] },
};
const isWebProvider = (provider) => Object.prototype.hasOwnProperty.call(WEB_AI_SITES, provider);
function providerForUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!['https:', 'http:'].includes(url.protocol)) return null;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    return Object.entries(WEB_AI_SITES).find(([, site]) => (site.hosts || []).some((allowed) => host === allowed || host.endsWith('.' + allowed))) || null;
  } catch (_) { return null; }
}
function isProviderAuthRedirect(provider, rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    const authHosts = {
      chatgpt: ['auth.openai.com', 'login.openai.com'],
      deepseek: ['auth.deepseek.com'],
      geminiWeb: ['accounts.google.com', 'myaccount.google.com'],
      claude: ['accounts.anthropic.com', 'auth.anthropic.com'],
      perplexity: ['auth.perplexity.ai'],
    };
    return (authHosts[provider] || []).includes(host);
  } catch (_) { return false; }
}

// High-compatibility text entry through Chrome DevTools Protocol.
// Chrome does not allow debugger as an optional permission; it is declared in manifest permissions.
const CDP_VERSION = '1.3';
const sleepCdp = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function cdpSend(tabId, method, params = {}) {
  return chrome.debugger.sendCommand({ tabId }, method, params);
}
const cdpTabQueues = new Map();
async function withAttachedDebugger(tabId, task) {
  // chrome.debugger permits one debugging session per target. Serialize every
  // attach/command/detach sequence to prevent status checks racing user requests.
  const previous = cdpTabQueues.get(tabId) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const tail = previous.catch(() => {}).then(() => gate);
  cdpTabQueues.set(tabId, tail);
  await previous.catch(() => {});
  let attached = false;
  try {
    await chrome.debugger.attach({ tabId }, CDP_VERSION);
    attached = true;
    return await task((method, params) => cdpSend(tabId, method, params));
  } finally {
    if (attached) await chrome.debugger.detach({ tabId }).catch(() => {});
    release();
    if (cdpTabQueues.get(tabId) === tail) cdpTabQueues.delete(tabId);
  }
}
function axProp(node, name) {
  const prop = (node.properties || []).find((item) => item.name === name);
  return prop && prop.value ? prop.value.value : undefined;
}
function axText(node, field) {
  return node && node[field] ? String(node[field].value || '') : '';
}
function cdpKeyPayload(key, code, modifiers = 0, windowsVirtualKeyCode = 0) {
  return { key, code, modifiers, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode };
}
async function cdpSelectAllAndDelete(send) {
  const isMac = /Mac/i.test((globalThis.navigator && (navigator.userAgentData?.platform || navigator.platform)) || '');
  const modifier = isMac ? 4 : 2;
  const modKey = isMac ? 'Meta' : 'Control';
  const modCode = isMac ? 'MetaLeft' : 'ControlLeft';
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...cdpKeyPayload(modKey, modCode, 0, isMac ? 91 : 17) });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...cdpKeyPayload('a', 'KeyA', modifier, 65) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...cdpKeyPayload('a', 'KeyA', modifier, 65) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...cdpKeyPayload(modKey, modCode, 0, isMac ? 91 : 17) });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...cdpKeyPayload('Backspace', 'Backspace', 0, 8) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...cdpKeyPayload('Backspace', 'Backspace', 0, 8) });
}
async function cdpFocusedEditorInfo(send) {
  const result = await send('Runtime.evaluate', {
    expression: `(()=>{const e=document.activeElement;if(!e)return null;const t=(e.tagName||'').toLowerCase();const ty=(e.getAttribute('type')||'').toLowerCase();const editable=t==='textarea'||(t==='input'&&!['password','search','email','file','checkbox','radio','submit','button'].includes(ty))||!!e.isContentEditable||e.getAttribute('role')==='textbox'||e.getAttribute('aria-multiline')==='true';const r=e.getBoundingClientRect();return {editable,visible:!!(r.width&&r.height),disabled:!!e.disabled||e.getAttribute('aria-disabled')==='true',readOnly:!!e.readOnly,type:ty,tag:t,value:typeof e.value==='string'?e.value:(e.innerText||e.textContent||''),role:e.getAttribute('role')||'',aria:e.getAttribute('aria-label')||''};})()`,
    returnByValue: true,
    awaitPromise: false,
  });
  return result && result.result ? result.result.value : null;
}
async function cdpClearFocusedExpected(send, expected) {
  const before = await cdpFocusedEditorInfo(send);
  const normalize = (value) => String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  if (!before || !before.editable || !before.visible || before.disabled || before.readOnly || normalize(before.value) !== normalize(expected)) {
    throw new Error('پاک‌سازی امن انجام نشد: مقدار ویرایشگر فعال دقیقاً با نشانه آزمایشی مطابقت ندارد.');
  }
  await cdpSelectAllAndDelete(send);
  const after = await cdpFocusedEditorInfo(send);
  if (after && after.editable && normalize(after.value)) {
    throw new Error('حذف نشانه در ویرایشگر فعال تأیید نشد.');
  }
  // React may replace the focused node immediately after deletion. If focus
  // leaves the editor, verify the random marker is absent from every live
  // editable node before treating cleanup as successful.
  const markerRemains = await cdpWaitEditableNode(send, String(expected), false, 350);
  if (markerRemains) throw new Error('نشانه آزمایشی هنوز در یک ویرایشگر زنده وجود دارد.');
  return { ok: true, method: 'cdp-verified-clear' };
}
async function cdpReadNode(send, objectId) {
  const result = await send('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: `function(){const e=this;const r=e.getBoundingClientRect();const s=getComputedStyle(e);const a=document.activeElement;return {tag:e.tagName||'',id:e.id||'',type:e.getAttribute('type')||'',role:e.getAttribute('role')||'',aria:e.getAttribute('aria-label')||'',placeholder:e.getAttribute('placeholder')||e.getAttribute('data-placeholder')||'',contenteditable:e.getAttribute('contenteditable')||'',isContentEditable:!!e.isContentEditable,readOnly:!!e.readOnly,value:typeof e.value==='string'?e.value:(e.innerText||e.textContent||''),visible:!!(r.width&&r.height)&&s.visibility!=='hidden'&&s.display!=='none',disabled:!!e.disabled||e.getAttribute('aria-disabled')==='true',focused:a===e||!!(a&&e.contains(a)),geometryScore:(r.width>=240?35:0)+(r.height>=28?15:0)+(r.top>innerHeight*0.45?20:0)+(r.bottom>innerHeight*0.72?20:0),rect:{x:r.x,y:r.y,width:r.width,height:r.height},outer:e.outerHTML?e.outerHTML.slice(0,500):''};}`,
    returnByValue: true,
    awaitPromise: false,
  });
  return result && result.result ? result.result.value : null;
}
function cdpEditableSearchExpression(searchValue, exact = false) {
  // Search the *live* page after typing, not merely the stale node that was
  // present before React/Lexical re-rendered the composer.
  const fn = function (needle, exactMatch) {
    const roots = [document];
    const seenRoots = new Set();
    const candidates = [];
    while (roots.length) {
      const root = roots.shift();
      if (!root || seenRoots.has(root)) continue;
      seenRoots.add(root);
      let elements = [];
      try { elements = Array.from(root.querySelectorAll('textarea,input,[contenteditable],[role="textbox"],[aria-multiline="true"]')); } catch (_) {}
      for (const el of elements) {
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute('type') || '').toLowerCase();
        if (['password','search','email','file','checkbox','radio','submit','button'].includes(type)) continue;
        const editable = tag === 'textarea' || tag === 'input' || !!el.isContentEditable || el.getAttribute('role') === 'textbox' || el.getAttribute('aria-multiline') === 'true';
        if (!editable || el.disabled || el.readOnly || el.getAttribute('aria-disabled') === 'true') continue;
        const value = typeof el.value === 'string' ? el.value : (el.innerText || el.textContent || '');
        const normalized = String(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
        const target = String(needle).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
        const matches = exactMatch ? normalized === target : String(value).includes(String(needle));
        if (matches) candidates.push({ el, length: String(value).length, tag, role: el.getAttribute('role') || '' });
      }
      let all = [];
      try { all = Array.from(root.querySelectorAll('*')); } catch (_) {}
      for (const el of all) {
        if (el.shadowRoot && !seenRoots.has(el.shadowRoot)) roots.push(el.shadowRoot);
        // Same-origin embedded documents can be inspected without leaving the
        // current CDP execution context; cross-origin/OOPIF frames remain isolated.
        if (String(el.tagName || '').toLowerCase() === 'iframe') {
          try { if (el.contentDocument && !seenRoots.has(el.contentDocument)) roots.push(el.contentDocument); } catch (_) {}
        }
      }
    }
    candidates.sort((a, b) => a.length - b.length);
    return candidates.length ? candidates[0].el : null;
  };
  return `(${fn.toString()})(${JSON.stringify(String(searchValue))},${exact ? 'true' : 'false'})`;
}
async function cdpFindEditableNode(send, searchValue, exact = false) {
  const evaluated = await send('Runtime.evaluate', {
    expression: cdpEditableSearchExpression(searchValue, exact),
    returnByValue: false,
    awaitPromise: false,
  });
  const objectId = evaluated && evaluated.result && evaluated.result.objectId;
  if (!objectId) return null;
  const requested = await send('DOM.requestNode', { objectId });
  const nodeId = requested && requested.nodeId;
  if (!nodeId) return null;
  const resolved = await send('DOM.resolveNode', { nodeId });
  const currentObjectId = resolved && resolved.object && resolved.object.objectId;
  if (!currentObjectId) return null;
  return { nodeId, objectId: currentObjectId, meta: await cdpReadNode(send, currentObjectId).catch(() => null) };
}
async function cdpWaitEditableNode(send, searchValue, exact = false, timeoutMs = 1800) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await cdpFindEditableNode(send, searchValue, exact).catch(() => null);
    if (found && found.meta && found.meta.visible) return found;
    await sleepCdp(70);
  }
  return null;
}
async function cdpRemoveMarkerFromNode(send, target, marker) {
  if (!target || !target.objectId) return false;
  const result = await send('Runtime.callFunctionOn', {
    objectId: target.objectId,
    functionDeclaration: `function(marker){
      const e=this, tag=String(e.tagName||'').toLowerCase();
      const read=()=>typeof e.value==='string'?e.value:(e.innerText||e.textContent||'');
      let value=String(read());
      const at=value.indexOf(marker);
      if(at<0)return {removed:true,remaining:false,value};
      if(tag==='textarea'||tag==='input'){
        const next=value.slice(0,at)+value.slice(at+marker.length);
        const proto=tag==='textarea'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;
        if(setter)setter.call(e,next);else e.value=next;
        e.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'deleteContentBackward',data:null}));
        e.dispatchEvent(new Event('change',{bubbles:true}));
      } else {
        const doc=e.ownerDocument||document;
        const walker=doc.createTreeWalker(e,NodeFilter.SHOW_TEXT);
        let node,removed=false;
        while((node=walker.nextNode())){
          const pos=String(node.nodeValue||'').indexOf(marker);
          if(pos<0)continue;
          const range=doc.createRange();range.setStart(node,pos);range.setEnd(node,pos+marker.length);
          const sel=doc.defaultView.getSelection();sel.removeAllRanges();sel.addRange(range);
          try{doc.execCommand('delete')}catch(_){}
          if(String(e.innerText||e.textContent||'').includes(marker)){
            const again=doc.createTreeWalker(e,NodeFilter.SHOW_TEXT);let n;
            while((n=again.nextNode())){const p=String(n.nodeValue||'').indexOf(marker);if(p<0)continue;const r=doc.createRange();r.setStart(n,p);r.setEnd(n,p+marker.length);r.deleteContents();break;}
          }
          e.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'deleteContentBackward',data:null}));
          removed=true;break;
        }
        if(!removed && String(e.innerText||e.textContent||'').trim()===marker){
          const range=doc.createRange();range.selectNodeContents(e);const sel=doc.defaultView.getSelection();sel.removeAllRanges();sel.addRange(range);
          try{doc.execCommand('delete')}catch(_){range.deleteContents()}
          e.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'deleteContentBackward',data:null}));
        }
      }
      value=String(read());
      return {removed:!value.includes(marker),remaining:value.includes(marker),value:value.slice(0,600)};
    }`,
    arguments: [{ value: marker }], returnByValue: true, awaitPromise: false,
  });
  const value = result && result.result && result.result.value;
  return !!(value && value.removed && !value.remaining);
}
async function cdpDocumentHasMarker(send, marker) {
  const expression = `(()=>{const m=${JSON.stringify(marker)};const roots=[document];const seen=new Set();while(roots.length){const r=roots.shift();if(!r||seen.has(r))continue;seen.add(r);let es=[];try{es=Array.from(r.querySelectorAll('*'))}catch(_){}for(const e of es){if(e.shadowRoot)roots.push(e.shadowRoot);const tag=String(e.tagName||'').toLowerCase();if((tag==='input'||tag==='textarea')&&String(e.value||'').includes(m))return true;}try{if(r.body&&String(r.body.innerText||'').includes(m))return true;const w=(r.ownerDocument||r).createTreeWalker(r.body||r,NodeFilter.SHOW_TEXT);let n;while((n=w.nextNode()))if(String(n.nodeValue||'').includes(m))return true;}catch(_){}}return false;})()`;
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: false });
  return !!(result && result.result && result.result.value);
}
async function cdpRemoveMarkerFromDocument(send, marker) {
  const expression = `(()=>{const m=${JSON.stringify(marker)};const roots=[document];const seen=new Set();let changed=false;while(roots.length){const r=roots.shift();if(!r||seen.has(r))continue;seen.add(r);let es=[];try{es=Array.from(r.querySelectorAll('*'))}catch(_){}for(const e of es){if(e.shadowRoot)roots.push(e.shadowRoot);const tag=String(e.tagName||'').toLowerCase();if(tag==='input'||tag==='textarea'){const v=String(e.value||'');if(v.includes(m)){const next=v.replace(m,'');const proto=tag==='textarea'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const set=Object.getOwnPropertyDescriptor(proto,'value')?.set;if(set)set.call(e,next);else e.value=next;e.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'deleteContentBackward',data:null}));changed=true;}}}const doc=r.ownerDocument||r;const start=r.body||r;try{const w=doc.createTreeWalker(start,NodeFilter.SHOW_TEXT);let n;while((n=w.nextNode())){const v=String(n.nodeValue||'');const at=v.indexOf(m);if(at<0)continue;const range=doc.createRange();range.setStart(n,at);range.setEnd(n,at+m.length);const sel=doc.defaultView.getSelection();sel.removeAllRanges();sel.addRange(range);try{doc.execCommand('delete')}catch(_){}if(String(n.nodeValue||'').includes(m)){const w2=doc.createTreeWalker(start,NodeFilter.SHOW_TEXT);let n2;while((n2=w2.nextNode())){const p=String(n2.nodeValue||'').indexOf(m);if(p<0)continue;const rr=doc.createRange();rr.setStart(n2,p);rr.setEnd(n2,p+m.length);rr.deleteContents();break;}}const host=n.parentElement&&n.parentElement.closest('[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"],textarea,input');if(host)host.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'deleteContentBackward',data:null}));changed=true;break;}}catch(_){}}return {changed,remaining:(()=>{const roots=[document];const seen=new Set();while(roots.length){const r=roots.shift();if(!r||seen.has(r))continue;seen.add(r);let es=[];try{es=Array.from(r.querySelectorAll('*'))}catch(_){}for(const e of es){if(e.shadowRoot)roots.push(e.shadowRoot);const tag=String(e.tagName||'').toLowerCase();if((tag==='input'||tag==='textarea')&&String(e.value||'').includes(m))return true;}try{if(r.body&&String(r.body.innerText||'').includes(m))return true;const w=(r.ownerDocument||r).createTreeWalker(r.body||r,NodeFilter.SHOW_TEXT);let n;while((n=w.nextNode()))if(String(n.nodeValue||'').includes(m))return true;}catch(_){}}return false;})()};})()`;
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: false });
  const value = result && result.result && result.result.value;
  return !!(value && value.changed && !value.remaining);
}
async function cdpCleanupMarkerEverywhere(send, marker, timeoutMs = 1800) {
  const deadline = Date.now() + timeoutMs;
  do {
    const found = await cdpFindEditableNode(send, marker, false).catch(() => null);
    if (found) {
      const removed = await cdpRemoveMarkerFromNode(send, found, marker).catch(() => false);
      if (!removed) await sleepCdp(70);
      else await sleepCdp(60);
    } else {
      if (!await cdpDocumentHasMarker(send, marker).catch(() => false)) return true;
      await cdpRemoveMarkerFromDocument(send, marker).catch(() => false);
      await sleepCdp(80);
    }
  } while (Date.now() < deadline);
  const editable = await cdpFindEditableNode(send, marker, false).catch(() => null);
  const anywhere = await cdpDocumentHasMarker(send, marker).catch(() => true);
  return !editable && !anywhere;
}
async function cdpFocusAndVerify(send, target) {
  if (!target || !target.nodeId || !target.objectId) return false;
  await send('DOM.focus', { nodeId: target.nodeId });
  const result = await send('Runtime.callFunctionOn', {
    objectId: target.objectId,
    functionDeclaration: `function(){const a=document.activeElement;return !!a&&(a===this||this.contains(a)||(this.getAttribute('role')==='textbox'&&this.contains(a)));}`,
    returnByValue: true,
    awaitPromise: false,
  });
  return !!(result && result.result && result.result.value === true);
}
async function cdpBackspace(send, count) {
  const n = Math.max(0, Math.min(64, Number(count) || 0));
  for (let i = 0; i < n; i++) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...cdpKeyPayload('Backspace', 'Backspace', 0, 8) });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...cdpKeyPayload('Backspace', 'Backspace', 0, 8) });
  }
}
async function cdpAxCandidates(send) {
  // Enable the DOM agent before requesting backend node ids or resolving AX nodes.
  await send('DOM.enable').catch(() => {});
  await send('Runtime.enable').catch(() => {});
  await send('Accessibility.enable').catch(() => {});
  const response = await send('Accessibility.getFullAXTree', {});
  const nodes = response && Array.isArray(response.nodes) ? response.nodes : [];
  return nodes.map((node) => {
    const role = axText(node, 'role').toLowerCase();
    const name = axText(node, 'name');
    const placeholder = axProp(node, 'placeholder') || '';
    const editable = axProp(node, 'editable');
    const multiline = axProp(node, 'multiline');
    const focused = axProp(node, 'focused');
    const value = axProp(node, 'value') || axText(node, 'value');
    const editableText = String(editable).toLowerCase();
    const isEditable = editable === true || ['true','plaintext','richtext'].includes(editableText);
    const isMultiline = multiline === true || String(multiline).toLowerCase() === 'true';
    let score = 0;
    if (role === 'textbox' || role === 'textfield') score += 140;
    if (role === 'searchbox') score -= 260;
    if (isEditable) score += 95;
    if (isMultiline) score += 45;
    if (focused === true || String(focused).toLowerCase() === 'true') score += 15;
    if (/(message|prompt|ask|chat|question|پیام|سؤال|پرسش)/i.test(`${name} ${placeholder}`)) score += 110;
    if (/(search|جستجو)/i.test(`${name} ${placeholder}`)) score -= 260;
    if (node.ignored) score -= 600;
    if (!node.backendDOMNodeId) score -= 600;
    if (value) score -= 80; // A populated field may be a user's draft; never overwrite it.
    return { node, role, name, placeholder, score, editable: isEditable, multiline: isMultiline, value };
  }).filter((x) => x.score >= 80 && x.node.backendDOMNodeId && !x.node.ignored && (x.editable || ['textbox','textfield'].includes(x.role)))
    .sort((a, b) => b.score - a.score).slice(0, 20);
}
async function cdpResolveNode(send, backendDOMNodeId) {
  const pushed = await send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: [backendDOMNodeId] });
  const nodeId = pushed && pushed.nodeIds && pushed.nodeIds[0];
  if (!nodeId) return null;
  const resolved = await send('DOM.resolveNode', { nodeId });
  const objectId = resolved && resolved.object && resolved.object.objectId;
  return objectId ? { nodeId, objectId } : null;
}
async function cdpSelectAllAndDelete(send) {
  const isMac = /Mac/i.test((globalThis.navigator && (navigator.userAgentData?.platform || navigator.platform)) || '');
  const modifier = isMac ? 4 : 2;
  const modKey = isMac ? 'Meta' : 'Control';
  const modCode = isMac ? 'MetaLeft' : 'ControlLeft';
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...cdpKeyPayload(modKey, modCode, 0, isMac ? 91 : 17) });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...cdpKeyPayload('a', 'KeyA', modifier, 65) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...cdpKeyPayload('a', 'KeyA', modifier, 65) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...cdpKeyPayload(modKey, modCode, 0, isMac ? 91 : 17) });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...cdpKeyPayload('Backspace', 'Backspace', 0, 8) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...cdpKeyPayload('Backspace', 'Backspace', 0, 8) });
}
async function cdpFocusedEditorInfo(send) {
  const result = await send('Runtime.evaluate', {
    expression: `(()=>{const e=document.activeElement;if(!e)return null;const t=(e.tagName||'').toLowerCase();const ty=(e.getAttribute('type')||'').toLowerCase();const editable=t==='textarea'||(t==='input'&&!['password','search','email','file','checkbox','radio','submit','button'].includes(ty))||!!e.isContentEditable||e.getAttribute('role')==='textbox'||e.getAttribute('aria-multiline')==='true';const r=e.getBoundingClientRect();return {editable,visible:!!(r.width&&r.height),disabled:!!e.disabled||e.getAttribute('aria-disabled')==='true',readOnly:!!e.readOnly,type:ty,tag:t,value:typeof e.value==='string'?e.value:(e.innerText||e.textContent||''),role:e.getAttribute('role')||'',aria:e.getAttribute('aria-label')||''};})()`,
    returnByValue: true,
    awaitPromise: false,
  });
  return result && result.result ? result.result.value : null;
}
async function cdpClearFocusedExpected(send, expected) {
  const before = await cdpFocusedEditorInfo(send);
  const normalize = (value) => String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  if (!before || !before.editable || !before.visible || before.disabled || before.readOnly || normalize(before.value) !== normalize(expected)) {
    throw new Error('پاک‌سازی امن انجام نشد: مقدار ویرایشگر فعال دقیقاً با نشانه آزمایشی مطابقت ندارد.');
  }
  await cdpSelectAllAndDelete(send);
  const after = await cdpFocusedEditorInfo(send);
  if (after && after.editable && normalize(after.value)) {
    throw new Error('حذف نشانه در ویرایشگر فعال تأیید نشد.');
  }
  // React may replace the focused node immediately after deletion. If focus
  // leaves the editor, verify the random marker is absent from every live
  // editable node before treating cleanup as successful.
  const markerRemains = await cdpWaitEditableNode(send, String(expected), false, 350);
  if (markerRemains) throw new Error('نشانه آزمایشی هنوز در یک ویرایشگر زنده وجود دارد.');
  return { ok: true, method: 'cdp-verified-clear' };
}
async function cdpAxProbe(send, finalText = null) {
  const candidates = await cdpAxCandidates(send);
  const diagnostics = [];
  for (const item of candidates) {
    const resolved = await cdpResolveNode(send, item.node.backendDOMNodeId).catch(() => null);
    if (!resolved) continue;
    const meta = await cdpReadNode(send, resolved.objectId).catch(() => null);
    if (!meta || !meta.visible || meta.disabled || meta.readOnly) continue;
    const geometryScore = Number(meta.geometryScore || 0);
    if (item.score + geometryScore < 115) {
      diagnostics.push({ name: item.name, placeholder: item.placeholder, reason: 'low-composer-confidence', score: item.score + geometryScore });
      continue;
    }
    const tag = String(meta.tag || '').toLowerCase();
    const editable = ['textarea','input'].includes(tag) || meta.isContentEditable || meta.contenteditable === 'true' || meta.contenteditable === 'plaintext-only' || item.role === 'textbox' || item.role === 'textfield';
    if (!editable || /search|password|email/i.test(`${item.name} ${item.placeholder} ${meta.type}`)) continue;
    if (String(meta.value || '').trim() || String(item.value || '').trim()) {
      diagnostics.push({ name: item.name, placeholder: item.placeholder, reason: 'draft-present' });
      continue;
    }
    if (!await cdpFocusAndVerify(send, resolved).catch(() => false)) {
      diagnostics.push({ name: item.name, placeholder: item.placeholder, reason: 'focus-not-confirmed' });
      continue;
    }

    const marker = 'YTSUB_PROBE_' + Math.random().toString(36).slice(2, 12).toUpperCase();
    let insertionAttempted = false;
    let found = null;
    try {
      // Mark the attempt before issuing CDP: even a rejected/partially applied command must trigger cleanup.
      insertionAttempted = true;
      await send('Input.insertText', { text: marker });
      found = await cdpWaitEditableNode(send, marker, false, 2400);
      if (!found || !found.meta || !String(found.meta.value || '').includes(marker)) {
        diagnostics.push({ name: item.name, placeholder: item.placeholder, reason: 'marker-not-found-in-live-page' });
      } else if (!await cdpFocusAndVerify(send, found).catch(() => false)) {
        diagnostics.push({ name: item.name, placeholder: item.placeholder, reason: 'marker-found-but-refocus-failed' });
      }
    } catch (error) {
      diagnostics.push({ name: item.name, placeholder: item.placeholder, reason: 'probe-input-error', error: error.message || String(error) });
    }

    // Never continue to another candidate until the unique marker is confirmed absent.
    const cleaned = insertionAttempted ? await cdpCleanupMarkerEverywhere(send, marker, 2200) : true;
    if (!cleaned) {
      return { ok: false, state: 'probe-cleanup-failed', error: 'نشانه آزمایشی وارد شد اما از تمام ویرایشگرهای زنده پاک نشد؛ برای جلوگیری از باقی‌ماندن متن، بررسی متوقف شد.' };
    }
    const probeMatched = !!(found && found.meta && String(found.meta.value || '').includes(marker));
    if (!probeMatched) continue;

    if (finalText === null) {
      return { ok: true, state: 'probed', method: 'cdp-accessibility-live-marker', editor: { role: item.role, name: item.name, placeholder: item.placeholder, tag, verifiedBy: 'live-dom-marker-search-and-cleanup' } };
    }

    // For actual prompt entry append a suffix sentinel; remove only the suffix after live-DOM verification.
    const suffix = 'YTSUBEND' + Math.random().toString(36).slice(2, 8).toUpperCase();
    await send('Input.insertText', { text: String(finalText) + suffix });
    const finalNode = await cdpWaitEditableNode(send, suffix, false, 4500);
    if (!finalNode || !finalNode.meta || !String(finalNode.meta.value || '').endsWith(suffix)) {
      const cleanupSuffix = await cdpCleanupMarkerEverywhere(send, suffix, 1800);
      return { ok: false, state: 'fill-unverified', error: cleanupSuffix ? 'متن ورودی کامل تأیید نشد؛ چیزی ارسال نشد.' : 'متن ورودی کامل تأیید نشد و پاک‌سازی نشانه نیز نیازمند بررسی دستی است.' };
    }
    if (!await cdpFocusAndVerify(send, finalNode).catch(() => false)) {
      const cleanupSuffix = await cdpCleanupMarkerEverywhere(send, suffix, 1800);
      return { ok: false, state: 'fill-unverified', error: cleanupSuffix ? 'فوکوس فیلد پس از تایپ تأیید نشد؛ چیزی ارسال نشد.' : 'فوکوس تأیید نشد و پاک‌سازی نشانه کامل نشد.' };
    }
    await cdpBackspace(send, suffix.length);
    const exact = await cdpWaitEditableNode(send, String(finalText), true, 4500);
    if (!exact || !exact.meta || String(exact.meta.value || '').replace(/\s+/g, ' ').trim() !== String(finalText).replace(/\s+/g, ' ').trim()) {
      return { ok: false, state: 'fill-unverified', error: 'متن کامل پس از حذف نشانه کنترلی تأیید نشد؛ پیام ارسال نمی‌شود.' };
    }
    return { ok: true, state: 'filled', method: 'cdp-accessibility-live-marker', editor: { role: item.role, name: item.name, placeholder: item.placeholder, tag, verifiedBy: 'live-dom-marker-search' }, length: String(finalText).length };
  }
  return { ok: false, state: 'no-accessible-composer', diagnostics, candidates: candidates.map((x) => ({ role: x.role, name: x.name, placeholder: x.placeholder, score: x.score, editable: x.editable, multiline: x.multiline })) };
}
async function handleWebAiCdpMessage(msg, sender) {
  const tabId = sender && sender.tab && sender.tab.id;
  if (!Number.isInteger(tabId)) return { ok: false, error: 'CDP فقط از تب وب AI قابل اجراست.' };
  const tabUrl = String(sender.tab.url || '');
  const providerEntry = providerForUrl(tabUrl);
  if (!providerEntry) return { ok: false, error: 'CDP فقط برای تب‌های اختصاصی سرویس‌های AI مجاز است.' };
  const [providerKey] = providerEntry;
  const { ai_web_tabs = {} } = await chrome.storage.local.get('ai_web_tabs');
  if (ai_web_tabs[providerKey] !== tabId) return { ok: false, error: 'این تب، تب ثبت‌شده سرویس هوش مصنوعی در افزونه نیست.' };
  const permitted = await chrome.permissions.contains({ permissions: ['debugger'] });
  if (!permitted) return { ok: false, state: 'permission_missing', error: 'مجوز debugger فعال نیست؛ افزونه را Reload و مجوز نصب را تأیید کنید.' };
  try {
    return await withAttachedDebugger(tabId, async (send) => {
      const operation = String(msg.operation || 'probe');
      if (operation === 'insertFocusedText') {
        const text = String(msg.text || '');
        if (!text || text.length > 70000) throw new Error('متن ورودی خالی یا بیش از حد طولانی است.');
        const active = await send('Runtime.evaluate', {
          expression: `(()=>{const e=document.activeElement;if(!e)return null;const t=(e.tagName||'').toLowerCase();const ty=(e.getAttribute('type')||'').toLowerCase();const editable=t==='textarea'||(t==='input'&&!['password','search','email','file','checkbox','radio','submit','button'].includes(ty))||!!e.isContentEditable||e.getAttribute('role')==='textbox'||e.getAttribute('aria-multiline')==='true';const r=e.getBoundingClientRect();return {editable,visible:!!(r.width&&r.height),disabled:!!e.disabled||e.getAttribute('aria-disabled')==='true',type:ty,role:e.getAttribute('role')||'',tag:t};})()`,
          returnByValue: true,
          awaitPromise: false,
        });
        const info = active && active.result && active.result.value;
        if (!info || !info.editable || !info.visible || info.disabled || ['password','search','email'].includes(info.type)) throw new Error('فوکوس Chrome روی یک ویرایشگر متنی معتبر تأیید نشد؛ متن ارسال نشد.');
        await send('Input.insertText', { text });
        return { ok: true, method: 'cdp-input-insertText', target: info };
      }
      if (operation === 'clearFocused') {
        return await cdpClearFocusedExpected(send, String(msg.text || ''));
      }
      if (operation === 'clearMarker') {
        const marker = String(msg.text || '');
        if (!/^YTSUB(?:_|)PROBE_[A-Z0-9]{6,20}$/i.test(marker)) throw new Error('نشانه پاک‌سازی معتبر نیست.');
        const ok = await cdpCleanupMarkerEverywhere(send, marker, 2200);
        if (!ok) throw new Error('نشانه آزمایشی در ویرایشگر زنده باقی مانده است.');
        return { ok: true, method: 'cdp-marker-only-cleanup' };
      }
      if (operation === 'pressEnter') {
        const active = await cdpFocusedEditorInfo(send);
        if (!active || !active.editable || !active.visible || active.disabled || active.readOnly || !String(active.value || '').trim()) {
          throw new Error('ارسال متوقف شد: فوکوس و متن موجود در ویرایشگر فعال تأیید نشد.');
        }
        await send('Input.dispatchKeyEvent', { type: 'keyDown', ...cdpKeyPayload('Enter', 'Enter', 0, 13) });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...cdpKeyPayload('Enter', 'Enter', 0, 13) });
        return { ok: true, method: 'cdp-keyboard-enter', target: { tag: active.tag, role: active.role } };
      }
      if (operation === 'probe' || operation === 'fill') {
        const text = operation === 'fill' ? String(msg.text || '') : null;
        if (text !== null && (!text || text.length > 70000)) throw new Error('متن ورودی خالی یا بیش از حد طولانی است.');
        return cdpAxProbe(send, text);
      }
      return { ok: false, error: 'عملیات CDP ناشناخته است.' };
    });
  } catch (error) {
    return { ok: false, state: 'cdp-attach-or-command-failed', error: error.message || String(error) };
  }
}

async function getWebTab(provider) {
  if (!isWebProvider(provider)) throw new Error('ارائه‌دهنده وب نامعتبر است.');
  const { ai_web_tabs = {} } = await chrome.storage.local.get('ai_web_tabs');
  const tabId = ai_web_tabs[provider];
  if (!tabId) return null;
  try { return await chrome.tabs.get(tabId); } catch (_) { return null; }
}

async function saveWebTab(provider, tabId) {
  const { ai_web_tabs = {} } = await chrome.storage.local.get('ai_web_tabs');
  ai_web_tabs[provider] = tabId;
  await chrome.storage.local.set({ ai_web_tabs });
}

async function removeWebTab(provider) {
  const { ai_web_tabs = {} } = await chrome.storage.local.get('ai_web_tabs');
  if (ai_web_tabs[provider]) {
    delete ai_web_tabs[provider];
    await chrome.storage.local.set({ ai_web_tabs });
  }
}

async function openWebAITab(provider) {
  const site = WEB_AI_SITES[provider];
  if (!site) throw new Error('ارائه‌دهنده وب نامعتبر است.');
  // Only the canonical launch origin is required to open the service. Redirect aliases are checked separately after navigation.
  const granted = await chrome.permissions.contains({ origins: [site.origin + '/*'] });
  if (!granted) return { ok: false, state: 'permission_missing', error: 'مجوز دسترسی دامنه این سرویس هنوز صادر نشده است.' };

  let tab = await getWebTab(provider);
  if (tab) {
    const knownHost = providerForUrl(tab.url || '')?.[0] === provider;
    const authRedirect = isProviderAuthRedirect(provider, tab.url || '');
    // Reuse a known provider tab or OAuth redirect. Recover stale/wrong tabs by
    // navigating the same registered tab back to its canonical service URL.
    if (!knownHost && !authRedirect) {
      tab = await chrome.tabs.update(tab.id, { url: site.url, active: true });
    } else {
      await chrome.tabs.update(tab.id, { active: true });
    }
    return { ok: true, tabId: tab.id, reused: true };
  }
  tab = await chrome.tabs.create({ url: site.url, active: true });
  await saveWebTab(provider, tab.id);
  return { ok: true, tabId: tab.id, reused: false };
}

async function webAITabOverview(provider) {
  const site = WEB_AI_SITES[provider];
  if (!site) return { provider, state: 'unsupported', message: 'ارائه‌دهنده ناشناخته است.' };
  const permitted = await chrome.permissions.contains({ origins: [site.origin + '/*'] });
  if (!permitted) return { provider, state: 'permission_missing', message: `مجوز دامنه اصلی ${site.origin} صادر نشده است.` };
  const tab = await getWebTab(provider);
  if (!tab) {
    await removeWebTab(provider);
    return { provider, state: 'tab_closed', message: 'تب اختصاصی باز نیست؛ برای اتصال آن را باز کنید.' };
  }
  if (tab.status !== 'complete') return { provider, state: 'loading', message: 'صفحه هنوز در حال بارگذاری است.', tabId: tab.id };
  if (providerForUrl(tab.url || '')?.[0] !== provider) {
    return { provider, state: 'login_flow', message: 'تب در مسیر ورود یا تغییر دامنه است؛ پس از بازگشت به سایت بررسی کنید.', tabId: tab.id };
  }
  return { provider, state: 'page_loaded', message: 'صفحه بارگذاری شده است؛ برای تأیید کادر گفتگو، «بررسی وضعیت» را بزنید.', tabId: tab.id };
}

const webBridgeInjectionCache = new Map();
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading' || changeInfo.url) webBridgeInjectionCache.delete(tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => webBridgeInjectionCache.delete(tabId));
async function injectWebBridge(tabId, url) {
  const key = `${tabId}|${url || ''}`;
  if (webBridgeInjectionCache.has(tabId) && webBridgeInjectionCache.get(tabId) === key) return { cached: true };
  const results = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] }, files: ['web-ai-adapter.js'],
    world: 'ISOLATED', injectImmediately: true,
  });
  webBridgeInjectionCache.set(tabId, key);
  return { injected: true, frames: (results || []).map((item) => item.frameId) };
}

async function webAIStatus(provider) {
  const site = WEB_AI_SITES[provider];
  if (!site) return { provider, state: 'unsupported', message: 'ارائه‌دهنده ناشناخته است.' };
  const permitted = await chrome.permissions.contains({ origins: [site.origin + '/*'] });
  if (!permitted) return { provider, state: 'permission_missing', message: `مجوز دامنه اصلی ${site.origin} صادر نشده است.` };
  const tab = await getWebTab(provider);
  if (!tab) {
    await removeWebTab(provider);
    return { provider, state: 'tab_closed', message: 'تب اختصاصی باز نیست؛ برای ورود آن را باز کنید.' };
  }
  if (tab.status !== 'complete') return { provider, state: 'loading', message: 'صفحه هنوز در حال بارگذاری است؛ بررسی خودکار ادامه پیدا می‌کند.', tabId: tab.id, retryAfterMs: 1400 };
  if (/^(chrome-error|chrome):\/\//i.test(String(tab.url || '')) || String(tab.url || '') === 'about:blank') {
    return { provider, state: 'site_load_failed', message: `Chrome نتوانست سایت ${site.name} را بارگذاری کند. نشانی فعلی تب: ${tab.url || 'نامشخص'}؛ این خطای شبکه/دسترسی است، نه خطای پیدا کردن کادر گفتگو.`, tabId: tab.id, tabUrl: tab.url || '' };
  }
  const matchedProvider = providerForUrl(tab.url || '');
  if (!matchedProvider || matchedProvider[0] !== provider) {
    const auth = isProviderAuthRedirect(provider, tab.url || '');
    return { provider, state: 'login_flow', message: `${auth ? 'ورود حساب' : 'تغییرمسیر سایت'} در جریان است (${(() => { try { return new URL(tab.url).hostname; } catch (_) { return 'دامنه نامشخص'; } })()}). پس از بازگشت به سایت دوباره بررسی کنید.`, tabId: tab.id };
  }
  // A canonical site may redirect to an alias host. Require permission for the
  // actual host before injecting, and explain exactly which origin is missing.
  let actualOrigin = '';
  try { actualOrigin = new URL(tab.url).origin; } catch (_) {}
  if (actualOrigin) {
    const allowedPatterns = site.permissionOrigins || [site.origin + '/*'];
    const exactPatternGranted = allowedPatterns.includes(actualOrigin + '/*')
      ? await chrome.permissions.contains({ origins: [actualOrigin + '/*'] })
      : actualOrigin === site.origin;
    if (!exactPatternGranted) return { provider, state: 'permission_missing', message: `سایت به ${actualOrigin} منتقل شده است؛ این دامنه در مجوزهای همین سرویس تعریف نشده یا تأیید نشده است.`, tabId: tab.id };
  }

  // A single status call must not launch several active probes. The page-side
  // bridge owns discovery/backoff; the service worker only injects once per
  // document and performs one bounded handshake.
  try {
    const injection = await injectWebBridge(tab.id, tab.url);
    const result = await chrome.tabs.sendMessage(tab.id, { type: 'YT_WEB_AI_V10_STATUS' }, { frameId: 0 });
    if (!result) return { provider, state: 'bridge_loading', message: 'پل در صفحه نصب شد اما هنوز پاسخ وضعیت آماده نیست؛ بررسی بعدی خودکار انجام می‌شود.', tabId: tab.id, retryAfterMs: 1200, injection };
    return { provider, tabId: tab.id, tabUrl: tab.url, ...(result || {}) };
  } catch (error) {
    const detail = String(error && error.message || error);
    if (/receiving end|could not establish connection|message port closed|frame with id|still loading/i.test(detail)) {
      webBridgeInjectionCache.delete(tab.id);
      return { provider, state: 'bridge_loading', message: `صفحه باز است؛ کانال افزونه هنوز آماده نشده و در نوبت بعد دوباره متصل می‌شود: ${detail}`, tabId: tab.id, retryAfterMs: 1600 };
    }
    return { provider, state: 'bridge_error', message: `اتصال به ${site.name} در ${tab.url} ناموفق شد: ${detail}`, tabId: tab.id, retryAfterMs: 3000 };
  }

}

async function waitForWebAIReady(provider, timeoutMs = 18000) {
  const started = Date.now();
  let last = null;
  const transient = new Set(['loading', 'page_loading', 'bridge_loading']);
  while (Date.now() - started < timeoutMs) {
    last = await webAIStatus(provider);
    if (last.state === 'ready' || !transient.has(last.state)) return last;
    const delay = Math.max(700, Math.min(2600, Number(last.retryAfterMs) || 1400));
    await sleep(delay);
  }
  return last || { provider, state: 'timeout', message: 'مهلت انتظار برای آماده‌شدن رابط گفتگو پایان یافت.' };
}

async function webAIRequest(message) {
  const { provider, requestId, system, user } = message;
  const site = WEB_AI_SITES[provider];
  if (!site) return { ok: false, fatal: true, error: 'ارائه‌دهنده وب نامعتبر است.' };
  const status = await waitForWebAIReady(provider, 18000);
  if (status.state !== 'ready') {
    return { ok: false, fatal: true, error: `${site.name}: ${status.message || status.state}` };
  }
  try {
    const response = await chrome.tabs.sendMessage(status.tabId, {
      type: 'YT_WEB_AI_V10_REQUEST', requestId, system, user,
      completionMarker: String(message.completionMarker || ''), firstId: Number(message.firstId) || 0, lastId: Number(message.lastId) || 0,
      timeoutMs: Math.max(30000, Math.min(600000, Number(message.timeoutMs) || 600000)),
    });
    if (!response || !response.ok) return { ok: false, fatal: !!(response && response.fatal), error: (response && response.error) || 'پاسخ از رابط وب دریافت نشد.' };
    return { ok: true, text: response.text, provider, capturedAt: response.capturedAt, completionVerified: response.completionVerified === true };
  } catch (error) {
    return { ok: false, fatal: false, error: 'ارتباط با تب هوش مصنوعی قطع شد: ' + error.message };
  }
}

// v1.17: تحویل سریع. Service Worker فقط درخواست را به تب می‌رساند و بلافاصله آزاد می‌شود؛
// وضعیت، متن جزئی و نتیجه‌ی نهایی را آداپتور داخل تب در chrome.storage.local (کلید ytsub_job:<id>) می‌نویسد
// و صفحه‌ی ویدیو مستقیماً از همان‌جا می‌خواند، پس مرگ/خاموشی Service Worker هیچ‌چیز را قطع نمی‌کند.
const USER_ACTION_STATES = new Set(['permission_missing', 'needs_login', 'tab_closed', 'login_flow', 'unsupported', 'unsupported_page', 'draft_conflict']);
async function webAIDispatch(message) {
  const { provider, requestId, system, user } = message;
  const site = WEB_AI_SITES[provider];
  if (!site) return { ok: false, userAction: true, error: 'ارائه‌دهنده وب نامعتبر است.' };
  const status = await waitForWebAIReady(provider, 18000);
  if (status.state !== 'ready') {
    return { ok: false, userAction: USER_ACTION_STATES.has(status.state), error: `${site.name}: ${status.message || status.state}` };
  }
  let ack = null;
  for (let attempt = 0; attempt < 3 && !(ack && ack.ok); attempt++) {
    try {
      ack = await chrome.tabs.sendMessage(status.tabId, {
        type: 'YT_WEB_AI_V10_REQUEST', async: true, requestId, system, user,
        completionMarker: String(message.completionMarker || ''), firstId: Number(message.firstId) || 0, lastId: Number(message.lastId) || 0,
        timeoutMs: Math.max(30000, Math.min(600000, Number(message.timeoutMs) || 600000)),
      }, { frameId: 0 });
    } catch (error) {
      ack = null;
      webBridgeInjectionCache.delete(status.tabId);
      try { await injectWebBridge(status.tabId, status.tabUrl); } catch (_) {}
      await sleep(400);
    }
  }
  if (!ack || !ack.ok) return { ok: false, error: 'تب هوش مصنوعی درخواست را تحویل نگرفت؛ هیچ پیامی ارسال نشد.' };
  return { ok: true, accepted: true, tabId: status.tabId };
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    const { ai_web_tabs = {} } = await chrome.storage.local.get('ai_web_tabs');
    let changed = false;
    for (const [provider, id] of Object.entries(ai_web_tabs)) {
      if (id === tabId) { delete ai_web_tabs[provider]; changed = true; }
    }
    if (changed) await chrome.storage.local.set({ ai_web_tabs });
  } catch (_) {}
});

// ---- نشان تعداد کارت‌های موعد مرور روی آیکن ----
async function updateBadge() {
  try {
    const { vocab = {} } = await chrome.storage.local.get('vocab');
    const now = Date.now();
    const due = Object.values(vocab).filter((v) => (v.due || 0) <= now).length;
    await chrome.action.setBadgeText({ text: due ? String(Math.min(due, 99)) : '' });
    await chrome.action.setBadgeBackgroundColor({ color: '#e53935' });
  } catch (e) {}
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.vocab) updateBadge();
});
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'badge') updateBadge(); });
chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('badge', { periodInMinutes: 30 });
  updateBadge();
});
chrome.runtime.onStartup.addListener(updateBadge);


// ---- پشتیبانی اختیاری از ویدیوهای HTML5 در همه وب‌سایت‌های HTTP(S) ----
// دسترسی فقط پس از اقدام صریح کاربر در پنجره افزونه درخواست می‌شود.
const UNIVERSAL_WEB_ORIGINS = ['http://*/*', 'https://*/*'];
async function registerUniversalMedia() {
  const granted = await chrome.permissions.contains({ origins: UNIVERSAL_WEB_ORIGINS });
  if (!granted) throw new Error('مجوز همه سایت‌ها صادر نشده است.');
  const ids = ['ytsub-universal-media'];
  const old = await chrome.scripting.getRegisteredContentScripts({ ids });
  if (old.length) await chrome.scripting.unregisterContentScripts({ ids });
  await chrome.scripting.registerContentScripts([{
    id: 'ytsub-universal-media',
    matches: UNIVERSAL_WEB_ORIGINS,
    js: ['common.js', 'ai.js', 'live-sync-core.js', 'content.js'],
    css: ['content.css'],
    allFrames: true,
    matchOriginAsFallback: true,
    runAt: 'document_idle',
    persistAcrossSessions: true
  }]);
  // اسکریپت‌های ثبت‌شده روی ناوبری‌های بعدی اجرا می‌شوند؛ تب‌های باز فعلی را هم فعال می‌کنیم.
  const tabs = await chrome.tabs.query({});
  let injected = 0;
  for (const tab of tabs) {
    if (!tab.id || !tab.url || /^(chrome|edge|about|devtools|chrome-extension):/i.test(tab.url)) continue;
    try {
      await chrome.scripting.insertCSS({ target: { tabId: tab.id, allFrames: true }, files: ['content.css'] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['common.js', 'ai.js', 'live-sync-core.js', 'content.js'] });
      injected++;
    } catch (_) { /* برخی فریم‌ها/صفحات محافظت‌شده اجازه تزریق نمی‌دهند. */ }
  }
  return { ok: true, registered: true, injected, message: 'پشتیبانی عمومی ویدیو فعال شد.' };
}

async function unregisterUniversalMedia() {
  const ids = ['ytsub-universal-media'];
  const old = await chrome.scripting.getRegisteredContentScripts({ ids });
  if (old.length) await chrome.scripting.unregisterContentScripts({ ids });
  return { ok: true, registered: false };
}

async function restoreUniversalMediaRegistration() {
  try {
    if (await chrome.permissions.contains({ origins: UNIVERSAL_WEB_ORIGINS })) {
      const old = await chrome.scripting.getRegisteredContentScripts({ ids: ['ytsub-universal-media'] });
      if (!old.length) await registerUniversalMedia();
    }
  } catch (_) {}
}
chrome.runtime.onStartup.addListener(restoreUniversalMediaRegistration);
chrome.runtime.onInstalled.addListener(restoreUniversalMediaRegistration);
chrome.permissions.onRemoved.addListener((removed) => {
  if ((removed.origins || []).some((origin) => UNIVERSAL_WEB_ORIGINS.includes(origin))) unregisterUniversalMedia().catch(() => {});
});


async function fetchCaptionResource(rawUrl) {
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('پروتکل فایل زیرنویس مجاز نیست.');
  const response = await fetch(url.href, { credentials: 'omit', cache: 'no-store', redirect: 'follow' });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const length = Number(response.headers.get('content-length') || 0);
  if (length > 5 * 1024 * 1024) throw new Error('فایل زیرنویس بیش از حد بزرگ است.');
  const text = await response.text();
  if (text.length > 5 * 1024 * 1024) throw new Error('فایل زیرنویس بیش از حد بزرگ است.');
  return { ok: true, text, contentType: response.headers.get('content-type') || '' };
}
