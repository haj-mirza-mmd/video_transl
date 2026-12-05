const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const adapter = fs.readFileSync(path.join(root, 'web-ai-adapter.js'), 'utf8');
const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const popup = fs.readFileSync(path.join(root, 'popup.js'), 'utf8');
const study = fs.readFileSync(path.join(root, 'study.js'), 'utf8');

assert.equal(manifest.version, '1.17.2');
assert.ok(manifest.permissions.includes('debugger'), 'debugger is declared as a required permission because Chrome does not allow it as optional');
assert.ok(!('optional_permissions' in manifest) || !manifest.optional_permissions.includes('debugger'), 'debugger is not incorrectly declared optional');

// Editor detection: generic, semantic and framework-specific editor structures.
for (const selector of ['[role="textbox"]', '[contenteditable="true"]', '[contenteditable="plaintext-only"]', '[data-lexical-editor="true"]', '[data-slate-editor="true"]', '.ProseMirror']) {
  assert.ok(adapter.includes(selector), `editor discovery includes ${selector}`);
}
assert.match(adapter, /function editorScore\(el\)/);
assert.match(adapter, /function collectEditorCandidates\(\)/);
assert.match(adapter, /async function probeDomEditor\(editor, requestId\)/);
assert.match(adapter, /YTSUB_PROBE_/);
assert.match(adapter, /waitForEditorContainingText\(marker/);
assert.match(adapter, /cleanupMarkerEverywhere\(marker/);
assert.match(adapter, /scrubLegacyProbeMarkers/);
assert.match(adapter, /probe-not-observed/);
assert.match(adapter, /async function discoverEditor\(requestId\)/);
assert.match(adapter, /function findEditorWithExactText/);
assert.match(adapter, /waitForEditorWithExactText/);
assert.match(adapter, /isFocusedWithinEditor/);
assert.match(adapter, /aria-multiline/);
assert.match(adapter, /cdpRequest\('probe'\)/);
assert.match(adapter, /nativeInsertText\(editor, text\)/);
assert.match(adapter, /cdpRequest\('insertFocusedText', text\)/);
assert.doesNotMatch(adapter, /editor\.textContent\s*=\s*text/, 'do not fake React/Lexical state by assigning textContent');

// Accessibility-tree and browser-level input fallback.
assert.match(background, /DOM\.enable/);
assert.match(background, /Runtime\.enable/);
assert.match(background, /Accessibility\.getFullAXTree/);
assert.match(background, /DOM\.pushNodesByBackendIdsToFrontend/);
assert.match(background, /DOM\.resolveNode/);
assert.match(background, /function cdpEditableSearchExpression/);
assert.match(background, /function cdpFocusedEditorInfo/);
assert.match(background, /async function cdpClearFocusedExpected/);
assert.match(background, /normalize\(before\.value\) !== normalize\(expected\)/);
assert.match(background, /cdpWaitEditableNode/);
assert.match(background, /live-dom-marker-search/);
assert.match(background, /focus-not-confirmed/);
assert.match(background, /marker-not-found-in-live-page/);
assert.match(background, /cdpCleanupMarkerEverywhere/);
assert.match(background, /Input\.insertText/);
assert.match(background, /Input\.dispatchKeyEvent/);
assert.match(background, /chrome\.debugger\.attach/);
assert.match(background, /cdpCleanupMarkerEverywhere/);
assert.match(background, /cdpRemoveMarkerFromNode/);
assert.match(background, /chrome\.permissions\.contains\(\{ permissions: \['debugger'\] \}\)/);
assert.match(background, /ai_web_tabs\[providerKey\] !== tabId/, 'CDP is limited to the extension-registered AI tab');
assert.match(background, /YT_WEB_AI_V10_CDP/);

// User consent and diagnostics.
assert.doesNotMatch(popup, /permissions\.request\(\{ permissions: \['debugger'\] \}\)/);
assert.doesNotMatch(popup, /enableCdpTyping/);
assert.match(study, /debugger_permission_missing/);
assert.match(study, /draft_conflict/);
assert.match(study, /enableChatgptCdp/);
assert.doesNotMatch(study, /permissions\.request\(\{ permissions: \['debugger'\] \}\)/);
assert.match(adapter, /YT_WEB_AI_V10_STATUS/);
assert.match(adapter, /YT_WEB_AI_V10_REQUEST/);
assert.match(adapter, /__YT_SUBTITLE_AI_BRIDGE_V10__/);
assert.doesNotMatch(adapter, /YT_WEB_AI_V9/);
assert.doesNotMatch(adapter, /YT_WEB_AI_V8/);
assert.doesNotMatch(adapter, /YT_WEB_AI_V7/);
assert.doesNotMatch(adapter, /YT_WEB_AI_V5/);
assert.doesNotMatch(adapter, /YT_WEB_AI_V4/);
assert.doesNotMatch(background, /YT_WEB_AI_V9/);
assert.doesNotMatch(background, /YT_WEB_AI_V8/);
assert.doesNotMatch(background, /YT_WEB_AI_V7/);
assert.doesNotMatch(background, /YT_WEB_AI_V5/);
assert.doesNotMatch(background, /YT_WEB_AI_V4/);

console.log('web-ai-bridge-regression: all assertions passed');
