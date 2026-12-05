/*
 * Private, user-driven DOM bridge for browser AI accounts.
 * Requests are serialized per provider tab. A response is returned only after
 * the provider's generation signal is gone and the assistant DOM has remained
 * unchanged for a conservative completion window. Partial streamed text is
 * never returned to the subtitle pipeline.
 *
 * This bridge uses browser-native MutationObserver/DOM APIs. Playwright,
 * Puppeteer and Selenium are Node/WebDriver automation runtimes and cannot be
 * safely embedded as in-page extension automation for a user's existing tab.
 */
(() => {
  'use strict';
  if (window.__YT_SUBTITLE_AI_BRIDGE_V10__ === 'v1.17.1') return;
  window.__YT_SUBTITLE_AI_BRIDGE_V10__ = 'v1.17.1';

  const PROVIDER_BY_HOST = {
    'chatgpt.com': 'chatgpt',
    'www.chatgpt.com': 'chatgpt',
    'chat.openai.com': 'chatgpt',
    'chat.deepseek.com': 'deepseek',
    'gemini.google.com': 'geminiWeb',
    'claude.ai': 'claude',
    'www.claude.ai': 'claude',
    'www.perplexity.ai': 'perplexity',
    'perplexity.ai': 'perplexity',
  };
  const currentHost = String(location.hostname || '').toLowerCase().replace(/\.$/, '');
  const provider = PROVIDER_BY_HOST[currentHost] || Object.entries(PROVIDER_BY_HOST).find(([base]) => currentHost.endsWith('.' + base))?.[1] || null;
  const cancelled = new Set();
  const requestJobs = new Map();
  let queueTail = Promise.resolve();
  let bridgeBlockedReason = '';
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const DEFAULT_TIMEOUT = 600000;
  const IDLE_AFTER_GENERATION_MS = 6500;
  // When a provider exposes no usable stop/busy signal, fail closed for a long
  // quiet period. This is intentionally longer than an ordinary token pause.
  const FALLBACK_QUIET_MS = 22000;

  // One persistent observer is cheaper and more reliable than repeatedly
  // scanning the complete document and re-registering observers while tokens stream.
  let sharedObserver = null;
  let statusPromise = null;
  let lastDiscoveryAt = 0;
  let lastDiscoverySignature = '';
  let lastDiscoveryResult = null;
  let bridgeStartedAt = Date.now();
  const domWaiters = new Set();
  const watchedRoots = new WeakSet();
  function observeRoot(root) {
    if (!root || watchedRoots.has(root) || !sharedObserver) return;
    watchedRoots.add(root);
    try { sharedObserver.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'aria-label', 'aria-busy', 'aria-disabled', 'title', 'type', 'class', 'hidden', 'style', 'data-testid', 'data-is-streaming', 'data-state', 'data-icon', 'data-action', 'data-tooltip', 'contenteditable', 'placeholder'] }); } catch (_) {}
    let all = [];
    try { all = [...root.querySelectorAll('*')]; } catch (_) {}
    for (const el of all) if (el.shadowRoot) observeRoot(el.shadowRoot);
  }
  function ensureSharedObserver() {
    if (sharedObserver || typeof MutationObserver === 'undefined') return;
    sharedObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes || []) {
          if (node && node.nodeType === 1) {
            if (node.shadowRoot) observeRoot(node.shadowRoot);
            let nested = [];
            try { nested = [...node.querySelectorAll('*')]; } catch (_) {}
            for (const el of nested) if (el.shadowRoot) observeRoot(el.shadowRoot);
          }
        }
      }
      for (const wake of [...domWaiters]) wake();
    });
    observeRoot(document.documentElement || document);
  }
  function waitForDomChange(maxWait = 500) {
    ensureSharedObserver();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        domWaiters.delete(finish);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, maxWait);
      domWaiters.add(finish);
    });
  }

  const visible = (el) => !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden';
  function deepQueryAll(selector, root = document) {
    const result = [];
    try { result.push(...root.querySelectorAll(selector)); } catch (_) {}
    let all = [];
    try { all = [...root.querySelectorAll('*')]; } catch (_) {}
    for (const el of all) if (el.shadowRoot) result.push(...deepQueryAll(selector, el.shadowRoot));
    return [...new Set(result)];
  }
  const clean = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/[\t ]+\n/g, '\n').trim();
  const normalizeCompare = (s) => clean(s).replace(/\s+/g, ' ');
  const elementText = (el) => el ? (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el.value : (el.innerText || el.textContent || '')) : '';

  const EDITORS = {
    chatgpt: [
      '#prompt-textarea', '[data-testid="prompt-textarea"]',
      '[role="textbox"][contenteditable="true"]', '[role="textbox"]',
      '[contenteditable="true"]', '[contenteditable="plaintext-only"]',
      '[data-lexical-editor="true"]', '[data-slate-editor="true"]',
      '.ProseMirror[contenteditable="true"]', 'textarea:not([readonly])',
    ],
    deepseek: ['textarea[placeholder]', '[role="textbox"]', '[contenteditable="true"]', 'textarea'],
    geminiWeb: ['rich-textarea [contenteditable="true"]', 'rich-textarea textarea', '[role="textbox"]', '[contenteditable="true"]', 'textarea'],
    claude: ['div[contenteditable="true"][data-placeholder]', 'div.ProseMirror[contenteditable="true"]', '[role="textbox"]', '[contenteditable="true"]', 'textarea'],
    perplexity: ['textarea[placeholder]', '[role="textbox"]', '[contenteditable="true"]', 'textarea'],
  };
  const MESSAGE_SELECTORS = {
    chatgpt: ['[data-message-author-role="assistant"]', '[data-turn="assistant"]', 'article[data-turn="assistant"]', '[data-testid^="conversation-turn"] div.markdown', 'div.markdown.prose'],
    deepseek: ['.ds-markdown', '[data-role="assistant"]', '[class*="assistant-message"]'],
    geminiWeb: ['.model-response-text', 'message-content', '[class*="model-response"]', '[data-message-author-role="model"]'],
    claude: ['.font-claude-message', '[data-testid*="message"] .prose', '[data-testid*="message"]'],
    perplexity: ['[data-testid*="answer"]', 'main .prose', 'main [class*="answer"]'],
  };
  const USER_MESSAGE_SELECTORS = {
    chatgpt: ['[data-message-author-role="user"]'],
    deepseek: ['[data-role="user"]', '[class*="user-message"]', '[class*="human-message"]'],
    geminiWeb: ['user-query', '[class*="user-query"]', '[data-message-author-role="user"]'],
    claude: ['[data-testid*="user-message"]', '[data-testid*="human-message"]'],
    perplexity: ['[data-testid*="user-query"]', '[data-testid*="question"]'],
  };
  const NEW_CHAT_SELECTORS = {
    chatgpt: ['button[data-testid="create-new-chat-button"]', 'button[aria-label*="New chat" i]', 'a[aria-label*="New chat" i]'],
    deepseek: ['button[aria-label*="New chat" i]', 'button[title*="New chat" i]'],
    geminiWeb: ['button[aria-label*="New chat" i]', 'button[aria-label*="Start a new chat" i]'],
    claude: ['a[href="/new"]', 'button[aria-label*="New chat" i]'],
    perplexity: ['button[aria-label*="New thread" i]', 'button[aria-label*="New chat" i]'],
  };
  const SEND_SELECTORS = [
    'button[data-testid="send-button"]',
    '[data-testid*="send" i]',
    '[role="button"][aria-label*="send" i]',
    '[data-tooltip*="send" i]',
    '[data-action*="send" i]',
    'button[aria-label*="Send message" i]',
    'button[aria-label*="Send prompt" i]',
    'button[aria-label*="Send" i]',
    'button[title*="Send" i]',
    'button[aria-label*="submit" i]',
    'button[title*="submit" i]',
    'button[type="submit"]',
    '[role="button"][aria-label*="ارسال"]',
    '[data-icon*="send" i]',
    '[aria-label*="ارسال"]',
    '[aria-label*="فرستادن"]',
  ];
  const STOP_SELECTORS = {
    chatgpt: ['button[data-testid="stop-button"]', 'button[aria-label*="Stop generating" i]', 'button[aria-label*="Stop streaming" i]'],
    deepseek: ['button[aria-label*="Stop generating" i]', 'button[title*="Stop generating" i]', 'button[data-testid*="stop" i]'],
    geminiWeb: ['button[aria-label*="Stop response" i]', 'button[aria-label*="Stop generating" i]', 'button[data-testid*="stop" i]'],
    claude: ['button[aria-label*="Stop response" i]', 'button[aria-label*="Stop generating" i]', 'button[data-testid*="stop" i]'],
    perplexity: ['button[aria-label*="Stop generating" i]', 'button[aria-label*="Stop response" i]', 'button[data-testid*="stop" i]'],
  };
  const CONTINUE_SELECTORS = [
    'button[aria-label*="Continue generating" i]',
    'button[title*="Continue generating" i]',
    'button[data-testid*="continue-generating" i]',
  ];

  function firstVisible(selectors, root = document) {
    for (const selector of selectors || []) {
      try {
        const el = deepQueryAll(selector, root).find(visible);
        if (el) return el;
      } catch (_) {}
    }
    return null;
  }

  let cachedEditor = null;
  let cachedEditorAt = 0;
  let cachedAccessibilityEditor = null;
  let lastVerifiedEditorState = null;
  let lastVerifiedEditorAt = 0;
  function editorScore(el) {
    const meta = [el.id, el.getAttribute('data-testid'), el.getAttribute('aria-label'),
      el.getAttribute('placeholder'), el.getAttribute('data-placeholder'),
      el.getAttribute('name'), el.getAttribute('role'), el.className && String(el.className)].join(' ').toLowerCase();
    const tag = String(el.tagName || '').toLowerCase();
    let score = 0;
    if (el.id === 'prompt-textarea') score += 260;
    if (/prompt-textarea|composer-input|chat-input/.test(meta)) score += 180;
    if (el.getAttribute('role') === 'textbox') score += 145;
    if (el.getAttribute('aria-multiline') === 'true') score += 95;
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === 'plaintext-only') score += 115;
    if (el.getAttribute('data-lexical-editor') === 'true' || el.getAttribute('data-slate-editor') === 'true') score += 110;
    if (/(message|prompt|ask|chat|question|پیام|سؤال|پرسش)/i.test(meta)) score += 100;
    if (/(multiline|composer|input-area|prompt)/i.test(meta)) score += 40;
    if (tag === 'textarea') score += 65;
    if (tag === 'input') score -= 80;
    if (el.closest('form')) score += 40;
    const scope = el.closest('[data-testid*="composer" i],[class*="composer" i],[class*="chat-input" i],[class*="prompt" i]');
    if (scope) score += 55;
    if (/(search|جستجو|sidebar|navigation|header|toolbar)/i.test(meta)) score -= 240;
    if (el.matches('input[type="search"],input[type="email"],input[type="password"],input[readonly],textarea[readonly]')) score -= 500;
    try {
      const r = el.getBoundingClientRect();
      if (r.width > 80 && r.height > 16) score += 20;
      if (r.top > innerHeight * 0.45) score += 25;
      if (r.bottom > innerHeight * 0.72) score += 30;
    } catch (_) {}
    return score;
  }
  function collectEditorCandidates() {
    if (!provider) return [];
    const selectors = [...new Set((EDITORS[provider] || []).concat([
      'textarea:not([readonly])', 'input:not([type="search"]):not([type="password"]):not([readonly])',
      '[role="textbox"]', '[contenteditable]', '[data-lexical-editor="true"]', '[data-slate-editor="true"]',
      '.ProseMirror[contenteditable="true"]', '[aria-multiline="true"]'
    ]))];
    const found = [];
    for (const selector of selectors) found.push(...deepQueryAll(selector));
    const unique = [...new Set(found)].filter((el) => {
      if (!visible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-hidden') === 'true') return false;
      if (el.matches('input[type="search"],input[type="email"],input[type="password"],input[readonly],textarea[readonly]')) return false;
      if (el.closest('[aria-hidden="true"],[inert]')) return false;
      const tag = String(el.tagName || '').toLowerCase();
      const editable = tag === 'textarea' || (tag === 'input' && !['search','password','email','file','checkbox','radio','button','submit'].includes(String(el.type || '').toLowerCase())) || !!el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === 'plaintext-only' || el.getAttribute('role') === 'textbox' || el.getAttribute('aria-multiline') === 'true' || el.getAttribute('data-lexical-editor') === 'true' || el.getAttribute('data-slate-editor') === 'true';
      if (!editable) return false;
      const meta = `${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-placeholder') || ''} ${el.getAttribute('name') || ''}`;
      if (/(search|جستجو)/i.test(meta) && !/(message|prompt|پیام)/i.test(meta)) return false;
      return true;
    });
    return unique.map((el) => ({ el, score: editorScore(el) })).sort((a, b) => b.score - a.score);
  }
  function findEditor() {
    if (cachedEditor && cachedEditor.isConnected && visible(cachedEditor) && Date.now() - cachedEditorAt < 30000) return cachedEditor;
    if (cachedEditor && (!cachedEditor.isConnected || !visible(cachedEditor))) { cachedEditor = null; cachedEditorAt = 0; lastVerifiedEditorState = null; }
    const candidates = collectEditorCandidates();
    const best = candidates.find((item) => item.score >= 100);
    if (!best) return null;
    return best.el;
  }
  async function cdpRequest(operation, text) {
    try {
      return await chrome.runtime.sendMessage({ type: 'YT_WEB_AI_V10_CDP', operation, text });
    } catch (error) {
      return { ok: false, state: 'bridge-unavailable', error: error.message || String(error) };
    }
  }
  function nativeInsertText(editor, text) {
    editor.focus();
    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      const proto = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      editor.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: text }));
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(editor, text); else editor.value = text;
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    selection.removeAllRanges();
    selection.addRange(range);
    let inserted = false;
    try { inserted = document.execCommand('insertText', false, text); } catch (_) {}
    if (!inserted) throw new Error('ویرایشگر ورودی برنامه‌محور را نپذیرفت؛ CDP ورودی واقعی Chrome لازم است.');
  }
  function nativeClearEditor(editor) {
    editor.focus();
    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      const proto = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(editor, ''); else editor.value = '';
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward', data: null }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(editor);
    const selection = window.getSelection();
    selection.removeAllRanges(); selection.addRange(range);
    let deleted = false;
    try { deleted = document.execCommand('delete'); } catch (_) {}
    if (!deleted) throw new Error('پاک‌سازی نشانه آزمایشی تأیید نشد.');
  }
  async function readbackUntil(editor, expected, timeoutMs = 1800) {
    const until = Date.now() + timeoutMs;
    const target = normalizeCompare(expected);
    while (Date.now() < until) {
      if (normalizeCompare(elementText(editor)) === target) return true;
      await waitForDomChange(100);
    }
    return normalizeCompare(elementText(editor)) === target;
  }
  function isFocusedWithinEditor(editor) {
    const active = document.activeElement;
    return !!editor && !!active && (active === editor || (editor.contains && editor.contains(active)));
  }
  function findEditorWithExactText(value) {
    const target = normalizeCompare(value);
    const candidates = collectEditorCandidates();
    if (cachedEditor && cachedEditor.isConnected && visible(cachedEditor)) candidates.unshift({ el: cachedEditor, score: editorScore(cachedEditor) + 20 });
    const matches = [...new Set(candidates.map((item) => item.el))]
      .filter((el) => visible(el) && normalizeCompare(elementText(el)) === target)
      .map((el) => ({ el, score: editorScore(el) }))
      .sort((a, b) => b.score - a.score);
    return matches[0] ? matches[0].el : null;
  }
  async function waitForEditorWithExactText(value, timeoutMs = 2200) {
    const end = Date.now() + timeoutMs;
    let found = null;
    while (Date.now() < end) {
      found = findEditorWithExactText(value);
      if (found) return found;
      await waitForDomChange(80);
    }
    return found;
  }
  function allEditableNodes() {
    // Include framework wrappers used by composer implementations even when
    // contenteditable is placed on a nested child or toggled during hydration.
    const selectors = [
      'textarea', 'input:not([type="search"]):not([type="password"]):not([type="email"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"])',
      '[contenteditable]', '[role="textbox"]', '[aria-multiline="true"]',
      '[data-lexical-editor="true"]', '[data-slate-editor="true"]',
      '.ProseMirror', '[data-placeholder]', '[data-testid*="composer" i] [data-testid*="input" i]',
    ].join(',');
    const nodes = deepQueryAll(selectors).filter((el) => {
      const tag = String(el.tagName || '').toLowerCase();
      const type = String(el.getAttribute('type') || '').toLowerCase();
      if (['password','search','email','file','checkbox','radio','submit','button'].includes(type)) return false;
      const editable = tag === 'textarea' || tag === 'input' || el.isContentEditable ||
        ['true','plaintext-only'].includes(String(el.getAttribute('contenteditable') || '').toLowerCase()) ||
        el.getAttribute('role') === 'textbox' || el.getAttribute('aria-multiline') === 'true' ||
        el.getAttribute('data-lexical-editor') === 'true' || el.getAttribute('data-slate-editor') === 'true' ||
        el.matches('.ProseMirror');
      return editable && visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
    });
    return [...new Set(nodes)];
  }
  function findProbeMarkersInEditors() {
    const pattern = /YTSUB(?:_|)PROBE_[A-Z0-9]{6,20}/gi;
    const selector = 'textarea,input,[contenteditable],[role="textbox"],[aria-multiline="true"],[data-lexical-editor="true"],[data-slate-editor="true"],.ProseMirror,[data-placeholder]';
    const roots = [document];
    const seen = new Set();
    const nodes = [];
    while (roots.length) {
      const root = roots.shift();
      if (!root || seen.has(root)) continue;
      seen.add(root);
      try { nodes.push(...root.querySelectorAll(selector)); } catch (_) {}
      let elements = [];
      try { elements = [...root.querySelectorAll('*')]; } catch (_) {}
      for (const el of elements) if (el.shadowRoot && !seen.has(el.shadowRoot)) roots.push(el.shadowRoot);
    }
    const found = new Map();
    for (const el of new Set(nodes)) {
      const tag = String(el.tagName || '').toLowerCase();
      const type = String(el.getAttribute('type') || '').toLowerCase();
      if (['password','search','email','file','checkbox','radio','submit','button'].includes(type)) continue;
      const value = elementText(el);
      let match;
      pattern.lastIndex = 0;
      while ((match = pattern.exec(value))) found.set(match[0].toUpperCase(), el);
    }
    return found;
  }
  function findEditorContainingText(value) {
    const needle = String(value || '');
    const nodes = allEditableNodes().filter((el) => elementText(el).includes(needle));
    nodes.sort((a, b) => {
      const al = elementText(a).length, bl = elementText(b).length;
      return al - bl || editorScore(b) - editorScore(a);
    });
    return nodes[0] || null;
  }
  async function waitForEditorContainingText(value, timeoutMs = 2200) {
    const end = Date.now() + timeoutMs;
    let found = null;
    while (Date.now() < end) {
      found = findEditorContainingText(value);
      if (found) return found;
      await waitForDomChange(70);
    }
    return found;
  }
  function dispatchEditorInput(el, inputType, data = null) {
    try { el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType, data })); }
    catch (_) { el.dispatchEvent(new Event('input', { bubbles: true, composed: true })); }
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
  }
  function removeMarkerFromEditable(el, marker) {
    if (!el || !marker) return false;
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input') {
      const value = String(el.value || '');
      const at = value.indexOf(marker);
      if (at < 0) return true;
      const next = value.slice(0, at) + value.slice(at + marker.length);
      const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, next); else el.value = next;
      dispatchEditorInput(el, 'deleteContentBackward', null);
      return !String(el.value || '').includes(marker);
    }
    const doc = el.ownerDocument || document;
    let removed = false;
    try {
      const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const at = String(node.nodeValue || '').indexOf(marker);
        if (at < 0) continue;
        const range = doc.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + marker.length);
        const selection = doc.defaultView.getSelection();
        selection.removeAllRanges(); selection.addRange(range);
        let usedCommand = false;
        try { usedCommand = doc.execCommand('delete'); } catch (_) {}
        if (!usedCommand || (el.isConnected && elementText(el).includes(marker))) {
          // Rebuild the range if a framework replaced the original text node.
          const freshWalker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let fresh;
          while ((fresh = freshWalker.nextNode())) {
            const pos = String(fresh.nodeValue || '').indexOf(marker);
            if (pos < 0) continue;
            const fallback = doc.createRange();
            fallback.setStart(fresh, pos); fallback.setEnd(fresh, pos + marker.length);
            fallback.deleteContents();
            break;
          }
        }
        dispatchEditorInput(el, 'deleteContentBackward', null);
        removed = true;
        break;
      }
    } catch (_) {}
    if (!removed && normalizeCompare(elementText(el)) === normalizeCompare(marker)) {
      try {
        el.focus();
        const range = doc.createRange(); range.selectNodeContents(el);
        const selection = doc.defaultView.getSelection(); selection.removeAllRanges(); selection.addRange(range);
        try { doc.execCommand('delete'); } catch (_) { range.deleteContents(); }
        if (elementText(el).includes(marker)) range.deleteContents();
        dispatchEditorInput(el, 'deleteContentBackward', null);
        removed = true;
      } catch (_) {}
    }
    return removed && !elementText(el).includes(marker);
  }
  async function cleanupMarkerEverywhere(marker, preferred = null, timeoutMs = 1800) {
    const end = Date.now() + timeoutMs;
    do {
      const nodes = allEditableNodes();
      if (preferred && preferred.isConnected && !nodes.includes(preferred)) nodes.unshift(preferred);
      nodes.sort((a, b) => elementText(a).length - elementText(b).length);
      for (const el of nodes) {
        if (!elementText(el).includes(marker)) continue;
        try { removeMarkerFromEditable(el, marker); } catch (_) {}
      }
      const still = findProbeMarkersInEditors().has(String(marker).toUpperCase());
      if (!still) return true;
      await waitForDomChange(80);
    } while (Date.now() < end);
    // Frameworks such as Perplexity's composer can replace the editable node
    // while keeping its internal draft. Ask Chrome's live DOM/CDP layer to
    // search all editable controls (including open shadow roots) and remove
    // only this exact randomized marker, preserving every other character.
    const cdp = await cdpRequest('clearMarker', marker);
    if (cdp && cdp.ok) {
      const until = Date.now() + 900;
      while (Date.now() < until && findProbeMarkersInEditors().has(String(marker).toUpperCase())) await waitForDomChange(60);
    }
    return !findProbeMarkersInEditors().has(String(marker).toUpperCase());
  }
  async function scrubLegacyProbeMarkers() {
    // Recover probe tokens left by older bridge versions, including when the
    // site's framework has replaced the original contenteditable DOM node.
    const found = findProbeMarkersInEditors();
    for (const [marker, el] of found) {
      const clean = await cleanupMarkerEverywhere(marker, el, 900);
      if (!clean) return false;
    }
    return findProbeMarkersInEditors().size === 0;
  }
  async function probeDomEditor(editor, requestId) {
    if (!editor || !visible(editor)) return { ok: false, reason: 'not-visible' };
    const before = normalizeCompare(elementText(editor));
    if (before) return { ok: false, reason: 'draft-present', message: 'در کادر گفتگو متن قبلی وجود دارد؛ برای جلوگیری از حذف پیش‌نویس، آن را خودکار تغییر ندادم.' };
    const marker = 'YTSUB_PROBE_' + Math.random().toString(36).slice(2, 10).toUpperCase();
    editor.focus();
    if (!isFocusedWithinEditor(editor)) return { ok: false, reason: 'focus-not-confirmed', message: 'فوکوس واقعی روی این کاندیدا تأیید نشد؛ تایپ آزمایشی انجام نشد.' };

    let insertionAttempted = false;
    let matchedEditor = null;
    let outcome = { ok: false, reason: 'probe-not-observed', message: 'نشانه آزمایشی در ویرایشگر زنده پیدا نشد.' };
    // DeepSeek/Claude/Gemini/Perplexity use the native editor path first; CDP
    // is a fallback. ChatGPT keeps CDP-first because its composer can reject
    // synthetic framework input. This avoids making every provider depend on
    // the privileged debugger transport.
    const methods = provider === 'chatgpt' ? ['cdp-input', 'native-input'] : ['native-input', 'cdp-input'];
    for (const method of methods) {
      try {
        insertionAttempted = true;
        if (method === 'cdp-input') {
          const result = await cdpRequest('insertFocusedText', marker);
          if (!result || !result.ok) throw new Error((result && result.error) || 'ورودی CDP در این تب در دسترس نیست.');
        } else {
          nativeInsertText(editor, marker);
        }
        // Frameworks may render the marker in nested nodes or replace the editor.
        matchedEditor = await waitForEditorContainingText(marker, 1600);
        if (matchedEditor) {
          if (!isFocusedWithinEditor(matchedEditor)) {
            matchedEditor.focus();
            if (!isFocusedWithinEditor(matchedEditor)) throw new Error('نشانه پیدا شد اما فوکوس ویرایشگر جدید تأیید نشد.');
          }
          outcome = { ok: true, method, editor: matchedEditor };
          break;
        }
        outcome = { ok: false, reason: 'probe-not-observed', message: `نشانه با روش ${method} در DOM زنده دیده نشد.` };
      } catch (error) {
        outcome = { ok: false, reason: 'input-rejected', message: error.message || String(error) };
      }
      // Never try another input route while a marker may still be present.
      if (insertionAttempted) {
        const cleanedBeforeFallback = await cleanupMarkerEverywhere(marker, matchedEditor || editor, 1300);
        if (!cleanedBeforeFallback) {
          cachedEditor = null; cachedEditorAt = 0; lastVerifiedEditorState = null;
          return { ok: false, reason: 'cleanup-failed', message: 'نشانه آزمایشی پاک نشد؛ مسیر جایگزین اجرا و هیچ پیام واقعی ارسال نشد. صفحه را Reload کنید.' };
        }
      }
      matchedEditor = null;
      if (outcome.ok) break;
    }

    // Critical invariant: every path after attempting insertion has a final cleanup pass.
    const clean = insertionAttempted ? await cleanupMarkerEverywhere(marker, matchedEditor || editor, 1800) : true;
    if (!clean) {
      cachedEditor = null; cachedEditorAt = 0; lastVerifiedEditorState = null;
      return { ok: false, reason: 'cleanup-failed', message: 'نشانه آزمایشی وارد شد اما پاک‌سازی کامل آن تأیید نشد؛ هیچ پیام واقعی ارسال نمی‌شود. صفحه را Reload کنید.' };
    }
    if (!outcome.ok) return outcome;

    const refreshed = matchedEditor && matchedEditor.isConnected && visible(matchedEditor)
      ? matchedEditor : findEditor();
    if (!refreshed || normalizeCompare(elementText(refreshed))) {
      return { ok: false, reason: 'cleanup-unverified', message: 'نشانه پاک شد اما خالی بودن ویرایشگر پس از پاک‌سازی تأیید نشد.' };
    }
    cachedEditor = refreshed;
    cachedEditorAt = Date.now();
    cachedAccessibilityEditor = null;
    lastVerifiedEditorState = { ok: true, method: outcome.method, editor: cachedEditor, accessibility: null };
    lastVerifiedEditorAt = Date.now();
    return { ok: true, method: outcome.method, editor: cachedEditor };
  }
  async function discoverEditor(requestId) {
    const staleMarkersClean = await scrubLegacyProbeMarkers();
    if (!staleMarkersClean) return { ok: false, reason: 'cleanup-failed', message: 'نشانه آزمایشی باقی‌مانده از نسخه قبلی قابل پاک‌سازی نبود؛ هیچ درخواست تازه‌ای ارسال نمی‌شود.' };
    const candidates = collectEditorCandidates();
    let draftCandidate = null;
    const diagnostics = [];
    for (const item of candidates.slice(0, 8)) {
      if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');
      const probe = await probeDomEditor(item.el, requestId);
      if (probe.ok) return probe;
      diagnostics.push({ score: item.score, tag: item.el.tagName, id: item.el.id || '', reason: probe.reason || 'probe-failed' });
      if (probe.reason === 'draft-present' && !draftCandidate && item.score >= 150) draftCandidate = probe;
      if (probe.reason === 'cleanup-failed') return probe;
    }
    if (draftCandidate) return draftCandidate;
    // If the framework does not expose a usable editor through ordinary DOM selectors,
    // use Chrome's Accessibility tree. The CDP fallback has its own guaranteed marker cleanup.
    const ax = await cdpRequest('probe');
    if (ax && ax.ok && ax.state === 'probed') {
      cachedAccessibilityEditor = ax.editor || null;
      lastVerifiedEditorState = { ok: true, method: ax.method, editor: null, accessibility: ax.editor || null };
      lastVerifiedEditorAt = Date.now();
      return lastVerifiedEditorState;
    }
    if (ax && ax.state === 'probe-cleanup-failed') {
      return { ok: false, reason: 'cleanup-failed', message: ax.error || 'نشانه آزمایشی پاک نشد؛ ارسال مسدود شد.', diagnostics };
    }
    return { ok: false, reason: 'editor-not-found', message: (ax && ax.error) || 'کادر نوشتن در DOM زنده و درخت Accessibility پیدا یا تأیید نشد. صفحه را Reload کنید و کادر خالی را دوباره بررسی کنید.', diagnostics: diagnostics.concat(ax && ax.candidates || []) };
  }
  function loginSignal() {
    // Avoid false positives from sidebar/navigation buttons that remain visible
    // after login. Prefer an auth route or an actual visible credential form.
    if (/\/(login|log-in|signin|sign-in|auth)(\/|\?|$)/i.test(location.pathname)) return true;
    const passwordField = deepQueryAll('input[type="password"],[autocomplete="current-password"],[name*="password" i]').some(visible);
    if (passwordField) return true;
    const authDialogs = deepQueryAll('[role="dialog"],main,form').filter(visible);
    for (const scope of authDialogs) {
      const email = deepQueryAll('input[type="email"],[autocomplete="username"]', scope).some(visible);
      const authAction = deepQueryAll('button[type="submit"],button,[role="button"]', scope).some((el) => visible(el) && /^(continue|next|sign in|log in|ورود|ادامه)$/i.test(`${el.innerText || ''} ${el.getAttribute('aria-label') || ''}`.trim()));
      if (email && authAction) return true;
    }
    return false;
  }

  function getAssistantNodes() {
    if (!provider) return [];
    const found = [];
    for (const selector of MESSAGE_SELECTORS[provider] || []) found.push(...deepQueryAll(selector));
    const unique = [...new Set(found)].filter(visible);
    return unique.filter((el) => !unique.some((other) => other !== el && other.contains(el)));
  }
  function getAssistantTexts() {
    const texts = getAssistantNodes().map((el) => clean(elementText(el))).filter((t) => t.length >= 3);
    return texts.filter((t, i) => texts.indexOf(t) === i);
  }
  function getUserMessageCount() {
    const found = [];
    for (const selector of USER_MESSAGE_SELECTORS[provider] || []) found.push(...deepQueryAll(selector));
    // Provider-independent accessibility fallbacks. These are used only for
    // submit confirmation, never as the sole way to choose a send control.
    for (const selector of ['[data-message-author-role="user"]', '[data-role="user"]', '[data-testid*="user-message" i]', '[data-testid*="user-query" i]', '[data-testid*="human-message" i]']) found.push(...deepQueryAll(selector));
    const unique = [...new Set(found)].filter(visible);
    return unique.filter((el) => !unique.some((other) => other !== el && other.contains(el))).length;
  }

  const SEND_WORDS = /(?:^|[\s_-])(send|submit|send message|send prompt|ارسال|فرستادن|envoyer|senden|enviar|invio|发送|送信|전송)(?:$|[\s_-])/i;
  const NEGATIVE_ACTION_WORDS = /(?:stop|cancel|abort|voice|microphone|record|attach|upload|file|image|search|new chat|new thread|clear|delete|close|توقف|لغو|میکروفون|پیوست|بارگذاری|جستجو)/i;
  const ACTION_SELECTOR = 'button,[role="button"],input[type="submit"],[tabindex="0"][aria-label],[data-testid*="send" i],[data-action*="send" i]';

  function referencedAccessibleText(el, attrName) {
    const ids = String(el.getAttribute(attrName) || '').split(/\s+/).filter(Boolean);
    return ids.map((id) => {
      const ref = document.getElementById(id);
      return ref ? (ref.innerText || ref.textContent || '') : '';
    }).join(' ');
  }

  function actionLabel(el) {
    if (!el) return '';
    const parts = [
      el.getAttribute('aria-label'), referencedAccessibleText(el, 'aria-labelledby'),
      referencedAccessibleText(el, 'aria-describedby'), el.getAttribute('title'),
      el.getAttribute('data-testid'), el.getAttribute('data-action'),
      el.getAttribute('data-icon'), el.getAttribute('data-tooltip'),
      el.getAttribute('data-tooltip-content'), el.getAttribute('data-state'),
      el.getAttribute('name'), el.getAttribute('value'), el.innerText, el.textContent,
      el.className && String(el.className),
    ];
    let icons = [];
    try {
      icons = [...el.querySelectorAll('svg,[role="img"],img,[data-icon],i,[class*="icon"]')].slice(0, 8).flatMap((node) => [
        node.getAttribute('aria-label'), node.getAttribute('title'), node.getAttribute('data-icon'),
        node.getAttribute('alt'), node.getAttribute('data-lucide'), node.getAttribute('class'),
        node.className && String(node.className), node.querySelector('title')?.textContent,
      ]);
    } catch (_) {}
    return parts.concat(icons).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  function isActionable(el) {
    if (!el || !visible(el)) return false;
    if (el.disabled || el.getAttribute('disabled') != null) return false;
    if (el.getAttribute('aria-disabled') === 'true' || el.getAttribute('data-disabled') === 'true') return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    const style = getComputedStyle(el);
    if (style.pointerEvents === 'none' || style.visibility === 'hidden') return false;
    return true;
  }

  function composerScope(editor) {
    if (!editor) return document;
    const form = editor.form || (editor.closest && editor.closest('form'));
    if (form) return form;
    const scope = editor.closest && editor.closest('[data-testid*="composer" i],[data-testid*="chat-input" i],[class*="composer" i],[class*="prompt" i],[class*="chat-input" i],[class*="input-area" i],[role="group"]');
    if (scope && scope !== editor) return scope;
    // Pick the smallest ancestor that contains the editor and nearby controls.
    let node = editor;
    for (let i = 0; node && i < 7; i++, node = node.parentElement) {
      if (!node.querySelector) continue;
      const controls = node.querySelectorAll('button,[role="button"],input[type="submit"]');
      if (controls && controls.length) return node;
    }
    return editor.parentElement || document;
  }

  function findSendButton(editor = findEditor()) {
    if (!editor) return null;
    const scope = composerScope(editor);
    const form = editor.form || (editor.closest && editor.closest('form'));
    const direct = firstVisible(SEND_SELECTORS, scope || document) || firstVisible(SEND_SELECTORS);
    if (direct && isActionable(direct)) {
      const label = actionLabel(direct);
      if (!NEGATIVE_ACTION_WORDS.test(label) && (SEND_WORDS.test(label) || /(?:paper[-_ ]?plane|arrow[-_ ]?up|arrowup|lucide-send|icon-send)/i.test(label) || (scope && scope.contains(direct)))) return direct;
    }

    // Index accessible actions in the active composer (including open shadow roots),
    // then rank by accessible name, form association, DOM order and geometry.
    const scoped = deepQueryAll(ACTION_SELECTOR, scope).filter(isActionable);
    const global = deepQueryAll(ACTION_SELECTOR).filter(isActionable);
    const candidates = [...new Set(scoped.concat(global.filter((el) => form && form.contains(el))))];
    const inComposer = candidates.filter((el) => !!(scope && scope.contains && scope.contains(el)) || !!(form && form.contains(el)));
    let best = null, bestScore = -Infinity;
    const editorRect = editor.getBoundingClientRect ? editor.getBoundingClientRect() : null;
    const lastIndex = Math.max(0, inComposer.length - 1);
    for (const el of inComposer) {
      const label = actionLabel(el);
      if (NEGATIVE_ACTION_WORDS.test(label)) continue;
      const inScope = !!(scope && scope.contains && scope.contains(el));
      const inForm = !!(form && form.contains(el));
      const type = String(el.getAttribute('type') || '').toLowerCase();
      const semanticSend = SEND_WORDS.test(label);
      const iconMeta = /(?:send|submit|paper[-_ ]?plane|arrow[-_ ]?up|arrowup|lucide-send|icon-send)/i.test(label);
      const isSubmit = type === 'submit' || el.matches('input[type="submit"]');
      const isButton = el.matches('button,[role="button"],input[type="submit"]');
      if (!semanticSend && !iconMeta && !(isSubmit && (inForm || inScope)) && !(isButton && inScope)) continue;
      let score = 0;
      if (semanticSend) score += 220;
      if (iconMeta) score += 145;
      if (isSubmit) score += 150;
      if (inForm) score += 60;
      if (inScope) score += 45;
      if (el.matches('button')) score += 12;
      if (!label && isButton) score += 14;
      const composerIndex = inComposer.indexOf(el);
      if (composerIndex >= 0 && composerIndex === lastIndex) score += 34;
      // Send controls commonly follow the editor and sit near its lower/right edge.
      try {
        const relation = editor.compareDocumentPosition(el);
        if (relation & Node.DOCUMENT_POSITION_FOLLOWING) score += 18;
      } catch (_) {}
      if (editorRect && el.getBoundingClientRect) {
        const r = el.getBoundingClientRect();
        const distance = Math.hypot((r.left + r.width / 2) - (editorRect.right - 12), (r.top + r.height / 2) - (editorRect.bottom - 8));
        if (Number.isFinite(distance)) score += Math.max(0, 32 - distance / 18);
      }
      // Avoid selecting a nearby attachment/voice action if another likely submit action exists.
      if (/attach|paperclip|image|upload|file|mic|microphone|voice|record/i.test(label)) score -= 250;
      if (score > bestScore) { best = el; bestScore = score; }
    }
    return bestScore >= 75 ? best : null;
  }
  function buttonLabel(el) {
    return `${el.innerText || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.getAttribute('data-testid') || ''}`.trim().toLowerCase();
  }
  function findStopControl() {
    const selected = firstVisible(STOP_SELECTORS[provider] || []);
    if (selected) return selected;
    return deepQueryAll('button,[role="button"]').filter(visible).find((el) => /^(stop|stop generating|stop response|stop streaming|توقف|توقف تولید)$/i.test(buttonLabel(el))) || null;
  }
  function hasBusyAssistantMarker() {
    // v1.17: فقط نشانه‌های صریح و نزدیک به پیام. کلاس‌های عمومی مثل thinking/loading در والدین دور
    // (و دکمه‌ی «Think» کادر پیام) باعث «فعال دیدنِ همیشگی» و توقف می‌شدند.
    const nodes = getAssistantNodes();
    const latest = nodes[nodes.length - 1];
    if (!latest) return false;
    let current = latest;
    for (let depth = 0; current && depth < 4; depth++, current = current.parentElement) {
      if (current.getAttribute('aria-busy') === 'true' || current.getAttribute('data-is-streaming') === 'true') return true;
      const cls = current.className && String(current.className).toLowerCase();
      if (cls && /(?:^|[\s_-])(?:result-streaming|is-streaming|streaming|generating)(?:$|[\s_-])/.test(cls)) return true;
    }
    return false;
  }
  function generationState() {
    const stop = findStopControl();
    const busy = hasBusyAssistantMarker();
    return { active: !!stop || busy, stop: !!stop, busy };
  }
  function findContinueControl() { return firstVisible(CONTINUE_SELECTORS); }

  async function setEditorText(editor, text) {
    if (!editor) {
      const filled = await cdpRequest('fill', text);
      if (filled && filled.ok && filled.state === 'filled') return { method: 'cdp-accessibility-live-marker', length: filled.length };
      throw new Error((filled && filled.error) || 'فیلد گفتگو پیدا نشد یا ورودی کامل در آن تأیید نشد.');
    }
    editor.focus();
    if (!isFocusedWithinEditor(editor)) throw new Error('فوکوس ویرایشگر قبل از تایپ تأیید نشد؛ متن به کنترل دیگری ارسال نشد.');
    // Reuse the input strategy that just passed the live-marker probe. This
    // prevents a provider that works through DOM input from failing only because
    // a debugger attach was attempted again for the final prompt.
    const preferredMethod = lastVerifiedEditorState && lastVerifiedEditorState.method;
    let method = preferredMethod || (provider === 'chatgpt' ? 'cdp-input' : 'native-input');
    try {
      if (method === 'cdp-input' || method === 'cdp-accessibility-live-marker') {
        const cdp = await cdpRequest('insertFocusedText', text);
        if (!cdp || !cdp.ok) throw new Error((cdp && cdp.error) || 'ورودی واقعی Chrome در دسترس نیست.');
        method = cdp.method || 'cdp-input';
      } else {
        nativeInsertText(editor, text);
      }
    } catch (primaryError) {
      // Do not blindly try a second method if any text may have reached the composer.
      const liveValue = normalizeCompare(elementText(findEditor() || editor));
      if (liveValue && liveValue !== normalizeCompare(text)) {
        throw new Error('ورودی ناقص یا متفاوت در کادر مشاهده شد؛ برای جلوگیری از تکرار، روش جایگزین اجرا نشد. ' + (primaryError.message || ''));
      }
      if (liveValue === normalizeCompare(text)) {
        // The exact prompt is already present; verify below without reinserting.
        method = 'readback-after-input-error';
      } else if (method === 'cdp-input' || method === 'cdp-accessibility-live-marker') {
        nativeInsertText(editor, text); method = 'native-input-fallback';
      } else {
        const cdp = await cdpRequest('insertFocusedText', text);
        if (!cdp || !cdp.ok) throw new Error((cdp && cdp.error) || primaryError.message || 'ورودی در ویرایشگر پذیرفته نشد.');
        method = cdp.method || 'cdp-input-fallback';
      }
    }
    let confirmedEditor = await waitForEditorWithExactText(text, 5000);
    if (!confirmedEditor && editor.isConnected && await readbackUntil(editor, text, 500)) confirmedEditor = editor;
    if (!confirmedEditor) {
      // Do not mutate textContent: it can make React/Lexical DOM look correct while
      // the app's internal composer state remains empty.
      throw new Error('متن در DOM زنده ویرایشگر پیدا و کامل تأیید نشد؛ برای جلوگیری از ارسال ناقص عملیات متوقف شد.');
    }
    cachedEditor = confirmedEditor;
    cachedEditorAt = Date.now();
    return { method, length: String(text).length, editor: confirmedEditor };
  }

  async function waitUntilIdle(requestId, timeoutMs = 45000) {
    const initial = generationState();
    if (!initial.active) return;
    const started = Date.now();
    let idleSince = 0;
    while (Date.now() - started < timeoutMs) {
      if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');
      await waitForDomChange(500);
      const state = generationState();
      if (state.active) idleSince = 0;
      else {
        if (!idleSince) idleSince = Date.now();
        if (Date.now() - idleSince >= 1200) return;
      }
    }
    // پاسخ قبلی بیش از حد طولانی «فعال» مانده؛ ادامه می‌دهیم (ارسال روی گفتگوی تازه/کادر آزاد انجام می‌شود).
    return;
  }

  async function startFreshThread(requestId) {
    await waitUntilIdle(requestId);
    const prior = getAssistantTexts();
    if (!prior.length) return;
    const button = firstVisible(NEW_CHAT_SELECTORS[provider] || []);
    if (!button) return; // Reuse the current thread, but the response baseline is tracked.
    button.click();
    const started = Date.now();
    let lastAxProbeAt = 0;
    while (Date.now() - started < 18000) {
      if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');
      await waitForDomChange(400);
      if (!getAssistantTexts().length && !generationState().active) {
        if (findEditor()) return;
        if (Date.now() - lastAxProbeAt >= 1400) {
          lastAxProbeAt = Date.now();
          const axProbe = await cdpRequest('probe');
          if (axProbe && axProbe.ok && axProbe.state === 'probed') return;
        }
      }
    }
    // v1.17: به‌جای توقف کل خط لوله، در همان گفتگو ادامه می‌دهیم؛ پاسخ با baseline (تعداد پیام‌های قبلی) جدا می‌شود.
    return;
  }

  function extractNewAssistantText(current, baseline) {
    if (current.length > baseline.length) return clean(current.slice(baseline.length).join('\n\n'));
    if (current.length && baseline.length && current[current.length - 1] !== baseline[baseline.length - 1]) return clean(current[current.length - 1]);
    if (current.length && current.length < baseline.length) return clean(current.join('\n\n'));
    return '';
  }

  // v1.17.2: «ارسال شد» فقط وقتی پذیرفته می‌شود که کادر واقعاً خالی/تغییر کرده باشد، یا پیام کاربرِ تازه‌ای
  // که نشانگر یکتای همین بلوک را دارد در صفحه ظاهر شود. شمارش پیام‌ها یا «در حال تولید» به‌تنهایی کافی نیست
  // (در گفتگوی بازاستفاده‌شده، DOM مجازی‌سازی‌شده و نشانه‌های قدیمی خطای مثبت می‌دادند و پیام هرگز ارسال نمی‌شد).
  function userMessageHasMarker(marker) {
    const key = markerKey(marker);
    if (!key) return false;
    const found = [];
    for (const selector of (USER_MESSAGE_SELECTORS[provider] || []).concat(['[data-message-author-role="user"]'])) found.push(...deepQueryAll(selector));
    return found.some((el) => markerKey(elementText(el)).includes(key));
  }
  async function waitForSubmission(editor, expectedPrompt, baselineUserCount, baselineAssistant, requestId, timeoutMs = 6500, marker = '') {
    const started = Date.now();
    const expected = normalizeCompare(expectedPrompt);
    while (Date.now() - started < timeoutMs) {
      if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');
      const currentEditor = findEditor() || editor || null;
      let promptStillThere = false;
      if (currentEditor) {
        const value = normalizeCompare(elementText(currentEditor));
        if (!value) return true;
        promptStillThere = value === expected;
        if (!promptStillThere) return true;
      }
      if (marker && userMessageHasMarker(marker)) return true;
      if (!promptStillThere) {
        if (getUserMessageCount() > baselineUserCount || generationState().active) return true;
        if (extractNewAssistantText(getAssistantTexts(), baselineAssistant)) return true;
      }
      await waitForDomChange(250);
    }
    return false;
  }

  async function attemptSubmit(editor, expectedPrompt, baselineUserCount, baselineAssistant, requestId, inputMethod = '', marker = '') {
    const attempts = [];
    // v1.17.2: متن‌های بلند چند ثانیه طول می‌کشد تا دکمه‌ی ارسال فعال شود؛ قبلاً فقط ~۰٫۵ ثانیه صبر می‌شد.
    if (editor) {
      const waitStart = Date.now();
      while (Date.now() - waitStart < 12000 && !findSendButton(findEditor() || editor)) {
        if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');
        await waitForDomChange(250);
      }
      editor = findEditor() || editor;
    }
    if (!editor) {
      attempts.push({ name: 'cdp-accessibility-enter', run: async () => { const result = await cdpRequest('pressEnter'); if (!result || !result.ok) throw new Error((result && result.error) || 'CDP Enter unavailable'); } });
    }
    const sendButton = editor ? findSendButton(editor) : null;
    if (sendButton) attempts.push({ name: 'semantic-button', run: () => { const fresh = findSendButton(findEditor() || editor) || sendButton; fresh.click(); } });
    const form = editor ? (editor.form || (editor.closest && editor.closest('form'))) : null;
    if (form && typeof form.requestSubmit === 'function') attempts.push({ name: 'form-requestSubmit', run: () => { const submitter = sendButton && String(sendButton.type || '').toLowerCase() === 'submit' ? sendButton : undefined; form.requestSubmit(submitter); } });
    // Real browser-level Enter is preferred over an untrusted synthetic KeyboardEvent.
    if (editor && String(inputMethod).startsWith('cdp')) attempts.push({ name: 'cdp-enter', run: async () => { const result = await cdpRequest('pressEnter'); if (!result || !result.ok) throw new Error((result && result.error) || 'CDP Enter unavailable'); } });
    // Last-resort synthetic keyboard action is scoped to the confirmed editor only.
    if (editor) attempts.push({ name: 'editor-enter', run: () => {
      editor.focus();
      const options = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
      editor.dispatchEvent(new KeyboardEvent('keydown', options));
      editor.dispatchEvent(new KeyboardEvent('keypress', options));
      editor.dispatchEvent(new KeyboardEvent('keyup', options));
    } });

    for (const attempt of attempts) {
      if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');
      try { await attempt.run(); } catch (_) {}
      if (await waitForSubmission(editor, expectedPrompt, baselineUserCount, baselineAssistant, requestId, 6500, marker)) return attempt.name;
      // Before trying another route verify that the prompt is still present and
      // no generation/message insertion started. Otherwise a delayed submit
      // could race with the fallback and duplicate the whole document.
      const nowEditor = findEditor() || editor || null;
      if (nowEditor) {
        const currentText = normalizeCompare(elementText(nowEditor));
        const stillHasPrompt = currentText.length > 0 && currentText === normalizeCompare(expectedPrompt);
        if (!stillHasPrompt || (marker && userMessageHasMarker(marker))) return attempt.name;
      } else if (generationState().active || getUserMessageCount() > baselineUserCount || extractNewAssistantText(getAssistantTexts(), baselineAssistant)) {
        return attempt.name;
      }
    }
    throw new Error('ارسال پیام از هیچ مسیر قابل‌تأییدی انجام نشد. متن در کادر باقی مانده است؛ از ارسال تکراری جلوگیری شد. صفحه را تازه‌سازی کنید یا یک‌بار دستی ارسال کنید.');
  }

  // ---- تشخیص قطعی پایان پاسخ (v1.16) ----
  // نشانگر یکتای پایان سند، سریع‌ترین و مطمئن‌ترین نشانه است: به‌محض دیدن آن (با یک بازخوانی پایدار
  // کوتاه) پاسخ تحویل می‌شود. اگر مدل نشانگر را نیاورد، دیدن «آخرین شناسه‌ی مورد انتظار» + سکوت کوتاه
  // کافی است. فقط در نبود هر دو، پنجره‌ی سکوت بلند و محافظه‌کارانه حفظ می‌شود؛ پاسخ ناقص هرگز تحویل نمی‌شود.
  const markerKey = (s) => String(s || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
  function hasCompletionMarker(text, marker) {
    const key = markerKey(marker);
    if (!key || !text) return false;
    return markerKey(String(text).slice(-Math.max(600, String(marker).length * 6))).includes(key);
  }
  function hasCueHeader(text, id) {
    if (!id || !text) return false;
    const norm = String(text).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
    return new RegExp('(?:^|\\n)[ \\t>*#_`-]*' + id + '[ \\t.:)*_`]*\\n\\s*(?:\\d{1,2}:)?\\d{1,2}:\\d{2}[,.]\\d{1,3}\\s*(?:-->|->|—>|–>|→|=>)').test(norm);
  }
  // <pure:extractResponseFromPageText>
  // v1.17.1: روش جایگزینِ مستقل از selector. اگر ChatGPT ساختار DOM را عوض کرده باشد، پاسخ از «متن صفحه»
  // استخراج می‌شود: آخرین سرآیندِ کپشن اولِ درخواست (شناسه + تایم‌کد) تا انتهای گفتگو. اگر این برش هنوز
  // بخشی از خودِ پرامپت کاربر باشد (نشانه‌های BEGIN/END_SOURCE_SRT)، رد می‌شود تا متن مبدأ هرگز ترجمه حساب نشود.
  function extractResponseFromPageText(pageText, firstId) {
    const original = String(pageText || '').replace(/\r\n?/g, '\n');
    if (!firstId || !original) return '';
    const norm = original.replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
    const re = new RegExp('(?:^|\\n)[ \\t>*#_`-]*' + Number(firstId) + '[ \\t.:)*_`]*\\n\\s*(?:\\d{1,2}:)?\\d{1,2}:\\d{2}[,.]\\d{1,3}\\s*(?:-->|->|—>|–>|→|=>)', 'g');
    let last = -1, m;
    while ((m = re.exec(norm)) !== null) { last = m.index + (norm[m.index] === '\n' ? 1 : 0); if (m[0].length === 0) re.lastIndex++; }
    if (last < 0) return '';
    const slice = original.slice(last).trim();
    if (/BEGIN_SOURCE_SRT|END_SOURCE_SRT|EXPECTED CUE COUNT|TASK INPUT/.test(slice)) return '';
    return slice;
  }
  // </pure:extractResponseFromPageText>
  function pageFallbackResponse(firstId) {
    const root = document.querySelector('main') || document.body;
    return extractResponseFromPageText(root ? (root.innerText || '') : '', firstId);
  }
  const MARKER_SETTLE_MS = 350;      // تثبیت کوتاه پس از دیدن نشانگر پایان
  const STALL_MS = 150000;           // اگر متن این‌قدر تغییر نکرد، پاسخ «گیر کرده» حساب می‌شود
  async function waitForResponse(baseline, requestId, timeoutMs, hints) {
    hints = hints || {};
    const stage = (name, extra) => { try { if (hints.onStage) hints.onStage(name, extra); } catch (_) {} };
    const partial = (text, markerSeen) => { try { if (hints.onPartial) hints.onPartial(text, { markerSeen: !!markerSeen }); } catch (_) {} };
    const started = Date.now();
    let latest = '';
    let lastTextChangeAt = Date.now();
    let sawGenerationSignal = false;
    let idleSince = 0;
    let markerSince = 0;
    stage('waiting');
    let lastFallbackAt = 0, fallbackCache = '', diagSent = false;
    const readCandidate = (force) => {
      const viaSelectors = extractNewAssistantText(getAssistantTexts(), baseline);
      if (viaSelectors && hasCueHeader(viaSelectors, hints.firstId)) return viaSelectors;
      const t = Date.now();
      if (force || t - lastFallbackAt >= 400) { lastFallbackAt = t; try { fallbackCache = pageFallbackResponse(hints.firstId); } catch (_) { fallbackCache = ''; } }
      return fallbackCache || viaSelectors;
    };
    while (Date.now() - started < timeoutMs) {
      if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');
      await waitForDomChange(150);
      const now = Date.now();
      if (!latest && !diagSent && now - started > 25000) { diagSent = true; stage('no-response-dom'); }
      const candidate = readCandidate(false);
      if (candidate && candidate !== latest) {
        latest = candidate;
        lastTextChangeAt = now;
        idleSince = 0;
        markerSince = 0;
        partial(latest, false);
      }
      if (!latest || latest.length < 5) continue;

      // ---- مسیر قطعی: نشانگر یکتای پایان سند (به‌جز وضعیت دکمه‌ی توقف به هیچ سیگنال دیگری وابسته نیست) ----
      if (hasCompletionMarker(latest, hints.completionMarker)) {
        if (!markerSince) { markerSince = now; stage('marker-seen'); partial(latest, true); }
        if (now - Math.max(markerSince, lastTextChangeAt) >= MARKER_SETTLE_MS) {
          const again = readCandidate(true);
          if (!again || again === latest) return latest;
          latest = again; lastTextChangeAt = Date.now(); markerSince = 0; partial(latest, false);
        }
        continue;
      }

      const state = generationState();
      if (state.active) { sawGenerationSignal = true; idleSince = 0; }
      // پاسخ از نظر متنی متوقف شده ولی نشانگر نیامده → فقط سقف سکوت (STALL) و قاعده‌ی پشتیبان
      if (now - lastTextChangeAt > STALL_MS) {
        throw new Error('تولید پاسخ بیش از ' + Math.round(STALL_MS / 1000) + ' ثانیه متوقف ماند و نشانگر پایان نیامد؛ کپشن‌های کامل‌شده حفظ شد و فقط باقی‌مانده دوباره پرسیده می‌شود.');
      }
      if (state.active) continue;
      if (!idleSince) idleSince = now;
      const lastHeaderSeen = hasCueHeader(latest, hints.lastId);
      const quietWindow = sawGenerationSignal
        ? (lastHeaderSeen ? 2800 : IDLE_AFTER_GENERATION_MS)
        : (lastHeaderSeen ? 9000 : FALLBACK_QUIET_MS);
      const quietSince = Math.max(lastTextChangeAt, idleSince);
      if (now - quietSince < quietWindow) continue;
      if (generationState().active) { sawGenerationSignal = true; idleSince = 0; continue; }
      if (findContinueControl()) {
        throw new Error('سایت گزینه «Continue generating» نشان می‌دهد؛ پاسخ ناقص است (کپشن‌های کامل‌شده حفظ شد).');
      }
      const finalCandidate = readCandidate(true);
      if (!finalCandidate || finalCandidate !== latest) {
        if (finalCandidate) { latest = finalCandidate; lastTextChangeAt = Date.now(); idleSince = 0; partial(latest, false); }
        continue;
      }
      return latest;
    }
    throw new Error(latest
      ? 'پاسخ هوش مصنوعی تا پایان قابل‌تأیید نشد؛ کپشن‌های کامل‌شده حفظ شد و فقط باقی‌مانده دوباره پرسیده می‌شود.'
      : 'پاسخی از هوش مصنوعی دریافت نشد؛ وضعیت تب و حساب را بررسی کنید.');
  }

  function candidateSignature(candidates) {
    return (candidates || []).slice(0, 12).map(({ el, score }) => {
      const tag = String(el.tagName || '').toLowerCase();
      const attrs = ['id', 'data-testid', 'role', 'placeholder', 'data-placeholder', 'aria-label', 'contenteditable', 'data-lexical-editor', 'data-slate-editor', 'aria-disabled', 'aria-busy']
        .map((name) => `${name}=${el.getAttribute(name) || ''}`).join(';');
      const classes = String(el.className && typeof el.className === 'string' ? el.className : '').slice(0, 180);
      const value = normalizeCompare(elementText(el));
      const draftState = value ? `nonempty:${value.length}` : 'empty';
      return `${tag}:${score}:${attrs}:class=${classes}:draft=${draftState}`;
    }).join('|');
  }
  function pageAgeMs() {
    try {
      const nav = performance.getEntriesByType('navigation')[0];
      if (nav && nav.loadEventEnd > 0) return Math.max(0, performance.now() - nav.loadEventEnd);
    } catch (_) {}
    return Math.max(0, Date.now() - bridgeStartedAt);
  }
  function readyStatus(discovered) {
    const sendControl = !!(discovered.editor && findSendButton(discovered.editor));
    const form = discovered.editor && (discovered.editor.form || (discovered.editor.closest && discovered.editor.closest('form')));
    const submitMethod = sendControl ? 'button' : form ? 'form' : discovered.editor ? 'enter-fallback' : 'cdp-accessibility-editor';
    return { state: 'ready', message: 'ویرایشگر این سرویس پیدا و با آزمون ورودی تأیید شد؛ هیچ نشانه آزمایشی باقی نمانده است.', sendControl, submitMethod, inputMethod: discovered.method, editorInfo: discovered.accessibility || undefined, title: document.title, host: location.hostname, candidateCount: 1 };
  }
  async function computeStatus() {
    if (bridgeBlockedReason) return { state: 'request_review_required', message: bridgeBlockedReason };
    if (!provider) return { state: 'unsupported_page', message: `دامنه پشتیبانی نمی‌شود: ${location.hostname}`, host: location.hostname };
    if (document.readyState !== 'complete') return { state: 'page_loading', message: 'سند سایت هنوز کامل بارگذاری نشده است.', title: document.title, host: location.hostname, retryAfterMs: 1500 };
    if (loginSignal()) return { state: 'needs_login', message: 'ورود به حساب لازم است؛ ورود را در همین سایت تکمیل کنید و دوباره بررسی وضعیت را بزنید.', title: document.title, host: location.hostname };

    const now = Date.now();
    const age = pageAgeMs();
    const cached = lastVerifiedEditorState;
    const cacheFresh = cached && now - lastVerifiedEditorAt < 15000 &&
      (cached.editor ? cached.editor.isConnected && visible(cached.editor) : !!cached.accessibility);
    if (cacheFresh) return readyStatus(cached);

    // Passive scan first. Do not type a probe token on every health poll.
    const candidates = collectEditorCandidates();
    const signature = candidateSignature(candidates);
    const firstHydrationGrace = 9000;
    const maxHydrationGrace = 90000;
    if (!candidates.length && age < firstHydrationGrace) {
      return { state: 'page_loading', message: 'صفحه بارگذاری شده؛ هنوز هیچ ویرایشگر متنی قابل‌مشاهده‌ای ساخته نشده است. پایش بدون تایپ ادامه دارد.', title: document.title, host: location.hostname, candidateCount: 0, retryAfterMs: 1800 };
    }

    const sameFailedSnapshot = lastDiscoveryResult && !lastDiscoveryResult.ok &&
      signature === lastDiscoverySignature && (now - lastDiscoveryAt) < 12000;
    if (sameFailedSnapshot) {
      const base = lastDiscoveryResult.message || lastDiscoveryResult.error || 'کادر نوشتن هنوز قابل‌تأیید نیست.';
      if (age < maxHydrationGrace) return { state: 'page_loading', message: `رابط هنوز در حال آماده‌شدن است؛ برای جلوگیری از تایپ آزمایشی تکراری، اسکن فعال تا تغییر DOM یا پایان فاصله ایمن متوقف شده است. ${base}`, title: document.title, host: location.hostname, candidateCount: candidates.length, retryAfterMs: Math.max(900, 12000 - (now - lastDiscoveryAt)) };
      return { state: 'editor_not_found', final: true, message: `${base} (سایت: ${location.hostname}؛ کاندیداها: ${candidates.length})`, title: document.title, host: location.hostname, candidateCount: candidates.length, diagnostics: lastDiscoveryResult.diagnostics || [] };
    }

    if (!candidates.length && age < 25000) {
      return { state: 'page_loading', message: 'هنوز ویرایشگر در DOM ظاهر نشده است؛ اسکن Accessibility پس از فرصت بارگذاری انجام می‌شود.', title: document.title, host: location.hostname, candidateCount: 0, retryAfterMs: 2500 };
    }

    lastDiscoveryAt = now;
    lastDiscoverySignature = signature;
    try {
      lastDiscoveryResult = await discoverEditor('status-probe');
    } catch (error) {
      lastDiscoveryResult = { ok: false, reason: 'probe-exception', message: `اسکن ویرایشگر خطای داخلی داد: ${error && error.message || String(error)}`, diagnostics: [] };
    }
    if (lastDiscoveryResult && lastDiscoveryResult.ok) return readyStatus(lastDiscoveryResult);
    if (lastDiscoveryResult && lastDiscoveryResult.reason === 'draft-present') {
      return { state: 'draft_conflict', message: lastDiscoveryResult.message || 'در کادر گفتگو متن پیش‌نویس وجود دارد؛ افزونه آن را تغییر نداده است.', title: document.title, host: location.hostname, candidateCount: candidates.length };
    }
    if (lastDiscoveryResult && ['cleanup-failed', 'probe-cleanup-failed'].includes(lastDiscoveryResult.reason)) {
      return { state: 'probe_cleanup_failed', message: lastDiscoveryResult.message || lastDiscoveryResult.error || 'نشانه آزمایشی پاک نشد؛ ارسال مسدود است.', diagnostics: lastDiscoveryResult.diagnostics || [], title: document.title, host: location.hostname };
    }
    const base = (lastDiscoveryResult && (lastDiscoveryResult.message || lastDiscoveryResult.error)) || 'کادر گفتگو در DOM و درخت Accessibility پیدا نشد.';
    if (age < maxHydrationGrace) {
      return { state: 'page_loading', message: `صفحه قابل‌دسترسی است اما Composer هنوز قابل‌تأیید نیست؛ اتصال به‌جای تکرار سریع، منتظر تغییر واقعی رابط می‌ماند. ${base}`, title: document.title, host: location.hostname, candidateCount: candidates.length, diagnostics: lastDiscoveryResult && lastDiscoveryResult.diagnostics || [], retryAfterMs: 2500 };
    }
    return { state: 'editor_not_found', final: true, message: `${base} (سایت: ${location.hostname}؛ وضعیت سند: ${document.readyState}؛ کاندیداها: ${candidates.length})`, diagnostics: lastDiscoveryResult && lastDiscoveryResult.diagnostics || [], title: document.title, host: location.hostname, candidateCount: candidates.length };
  }
  function status() {
    if (statusPromise) return statusPromise;
    statusPromise = computeStatus();
    return statusPromise.finally(() => { statusPromise = null; });
  }

  async function submit(payload) {
    const { requestId, system, user, timeoutMs = DEFAULT_TIMEOUT } = payload;
    if (!provider) throw new Error('ارائه‌دهنده وب شناسایی نشد.');
    const st = await status();
    if (st.state !== 'ready') throw new Error(st.message || 'ابتدا در وب‌سایت وارد شوید.');
    if (clean(user).length > 65000) throw new Error('متن درخواست برای ارسال به رابط وب بیش از حد طولانی است.');
    if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');

    const stage = (name, extra) => { try { if (payload.onStage) payload.onStage(name, extra); } catch (_) {} };
    stage('fresh-thread');
    await waitUntilIdle(requestId);
    await startFreshThread(requestId);
    if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');
    let editor = findEditor();
    const baseline = getAssistantTexts();
    const baselineUserCount = getUserMessageCount();
    const prompt = `${system}\n\n--- TASK INPUT ---\n${user}\n\nIMPORTANT: This is a new, isolated task. Ignore any earlier conversations. Follow the requested output schema exactly. Do not add a preface or markdown fences.`;
    stage('typing');
    // v1.17.2: متن بازمانده از تلاش ناموفق قبلی باید پاک شود؛ ورودی CDP در محل نشانگر اضافه می‌کند و متن را خراب می‌کند.
    if (editor) {
      const stale = elementText(editor);
      if (normalizeCompare(stale)) {
        try { nativeClearEditor(editor); } catch (_) {}
        await waitForDomChange(200);
        const left = elementText(findEditor() || editor);
        if (normalizeCompare(left)) { try { await cdpRequest('clearFocused', left); } catch (_) {} await waitForDomChange(300); }
        editor = findEditor() || editor;
      }
    }
    const fillResult = await setEditorText(editor, prompt);
    editor = fillResult.editor || findEditor() || editor;
    let ready = false;
    for (let i = 0; i < 30; i++) {
      if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');
      if (editor ? normalizeCompare(elementText(editor)) === normalizeCompare(prompt) : true) { ready = true; break; }
      await waitForDomChange(250);
    }
    if (!ready) throw new Error('متن کامل در کادر پیام ثبت نشد؛ برای جلوگیری از ارسال ناقص، عملیات متوقف شد.');

    let refreshedEditor = findEditor() || editor;
    let send = null;
    for (let i = 0; i < 8; i++) {
      refreshedEditor = findEditor() || refreshedEditor;
      send = findSendButton(refreshedEditor);
      const associatedForm = refreshedEditor && (refreshedEditor.form || (refreshedEditor.closest && refreshedEditor.closest('form')));
      if (send || (associatedForm && typeof associatedForm.requestSubmit === 'function') || i >= 3) break;
      await waitForDomChange(180);
    }
    // Button detection is advisory; the verified multi-strategy submitter can
    // use the associated form or editor keyboard only after a strict no-submit check.
    let submissionAttempted = false;
    try {
      submissionAttempted = true;
      stage('sending');
      await attemptSubmit(refreshedEditor, prompt, baselineUserCount, baseline, requestId, fillResult.method, payload.completionMarker || '');
      stage('sent', { submitted: true });
      const answer = await waitForResponse(baseline, requestId, Math.max(30000, Math.min(600000, Number(timeoutMs) || DEFAULT_TIMEOUT)), { completionMarker: payload.completionMarker, firstId: payload.firstId, lastId: payload.lastId, onStage: payload.onStage, onPartial: payload.onPartial });
      return { text: answer, provider, title: document.title, url: location.href, capturedAt: Date.now(), completionVerified: true };
    } catch (error) {
      if (submissionAttempted && !payload.async) {
        bridgeBlockedReason = 'وضعیت درخواست قبلی پس از ارسال قابل‌تأیید نشد؛ برای جلوگیری از تداخل، ارسال بعدی مسدود شده است. ابتدا تولید پاسخ را در سایت بررسی کنید و سپس تب هوش مصنوعی را Reload کنید.';
      }
      throw error;
    }
  }

  // A per-tab promise queue is the hard serialization boundary. Even if two
  // callers race, this page never types a second prompt while the first is active.
  function enqueueSubmit(payload) {
    const requestId = String(payload.requestId || '');
    if (!requestId) return Promise.reject(new Error('شناسه درخواست موجود نیست.'));
    if (requestJobs.has(requestId)) return requestJobs.get(requestId);
    const job = queueTail.then(() => {
      if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');
      return submit(payload);
    });
    requestJobs.set(requestId, job);
    queueTail = job.catch(() => undefined);
    job.finally(() => requestJobs.delete(requestId)).catch(() => {});
    return job;
  }

  // ===== v1.17: کارهای ناهمگام با وضعیت ماندگار در chrome.storage.local =====
  // رکورد ytsub_job:<requestId> = { state: queued|running|done|error, stage, partial, text, heartbeatAt, submitted, ... }
  // صفحه‌ی ویدیو آن را با storage.onChanged می‌خواند؛ هیچ پیام طولانی‌ای بین اجزای افزونه معلق نمی‌ماند.
  const JOB_PREFIX = 'ytsub_job:';
  const asyncJobs = new Map();
  const STAGE_LABEL_ERRORS = /(?:permission|login|ورود|مجوز)/i;

  function createJob(requestId) {
    const key = JOB_PREFIX + requestId;
    const data = { requestId, state: 'queued', stage: 'queued', partial: '', text: '', error: '', userAction: false,
      submitted: false, markerSeen: false, completionVerified: false, startedAt: Date.now(), heartbeatAt: Date.now(), updatedAt: Date.now() };
    let writeChain = Promise.resolve();
    let flushTimer = null;
    let finished = false;
    const write = () => {
      data.updatedAt = Date.now();
      const snapshot = Object.assign({}, data);
      writeChain = writeChain.then(() => chrome.storage.local.set({ [key]: snapshot })).catch(() => {});
      return writeChain;
    };
    const heartbeat = setInterval(() => { if (!finished) { data.heartbeatAt = Date.now(); write(); } }, 1500);
    return {
      key, data,
      set(patch, immediate) {
        if (finished) return Promise.resolve();
        Object.assign(data, patch);
        data.heartbeatAt = Date.now();
        if (immediate) { clearTimeout(flushTimer); flushTimer = null; return write(); }
        if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; write(); }, 250);
        return Promise.resolve();
      },
      partial(text, info) {
        const patch = { partial: String(text || '') };
        if (info && info.markerSeen) patch.markerSeen = true;
        return this.set(patch, !!(info && info.markerSeen));
      },
      async finish(patch) {
        if (finished) return;
        Object.assign(data, patch);
        finished = true;
        clearInterval(heartbeat);
        clearTimeout(flushTimer);
        data.heartbeatAt = Date.now();
        await write();
      },
    };
  }

  function startAsyncJob(message) {
    const requestId = String(message.requestId || '');
    if (!requestId || asyncJobs.has(requestId)) return;
    const job = createJob(requestId);
    asyncJobs.set(requestId, job);
    job.set({ state: 'queued', stage: 'queued' }, true);
    const run = queueTail.then(async () => {
      if (cancelled.has(requestId)) throw new DOMException('Aborted', 'AbortError');
      job.set({ state: 'running', stage: 'checking-page' }, true);
      const result = await submit(Object.assign({}, message, {
        async: true,
        onStage: (name, extra) => job.set(Object.assign({ stage: name }, extra || {}), name === 'sent' || name === 'marker-seen'),
        onPartial: (text, info) => job.partial(text, info),
      }));
      await job.finish({ state: 'done', stage: 'done', text: result.text, partial: result.text, completionVerified: result.completionVerified === true, markerSeen: true });
    }).catch(async (error) => {
      const aborted = error && error.name === 'AbortError';
      await job.finish({
        state: 'error', stage: 'error',
        error: aborted ? 'درخواست لغو شد.' : (error && error.message || String(error)),
        userAction: !aborted && STAGE_LABEL_ERRORS.test(String(error && error.message || '')) && !job.data.submitted,
      });
    }).finally(() => {
      cancelled.delete(requestId);
      setTimeout(() => asyncJobs.delete(requestId), 60000);
      // رکوردهای قدیمی همین تب (اگر صفحه‌ی ویدیو پاکشان نکرد) پس از ۱۵ دقیقه حذف می‌شوند.
      setTimeout(() => { try { chrome.storage.local.remove(JOB_PREFIX + requestId); } catch (_) {} }, 15 * 60000);
    });
    queueTail = run.catch(() => undefined);
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !String(message.type || '').startsWith('YT_WEB_AI_')) return;
    if (message.type === 'YT_WEB_AI_V10_REQUEST' && message.async === true) {
      try { startAsyncJob(message); sendResponse({ ok: true, accepted: true, requestId: String(message.requestId || '') }); }
      catch (error) { sendResponse({ ok: false, error: error && error.message || String(error) }); }
      return;
    }
    if (message.type === 'YT_WEB_AI_V10_STATUS') {
      status().then(sendResponse, (error) => sendResponse({ state: 'error', message: error.message }));
      return true;
    }
    if (message.type === 'YT_WEB_AI_V10_CANCEL') {
      cancelled.add(String(message.requestId || ''));
      sendResponse({ ok: true });
      return;
    }
    if (message.type === 'YT_WEB_AI_V10_REQUEST') {
      enqueueSubmit(message).then((result) => sendResponse({ ok: true, ...result }), (error) => sendResponse({
        ok: false,
        error: error && error.name === 'AbortError' ? 'درخواست لغو شد.' : (error.message || String(error)),
        // After a message may have been submitted, retrying automatically could
        // duplicate a long prompt. The caller must review and explicitly retry.
        fatal: error && error.name !== 'AbortError',
      })).finally(() => cancelled.delete(String(message.requestId || '')));
      return true;
    }
  });
})();
