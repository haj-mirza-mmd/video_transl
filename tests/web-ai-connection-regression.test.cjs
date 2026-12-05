const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const adapter = fs.readFileSync(path.join(root, 'web-ai-adapter.js'), 'utf8');
const study = fs.readFileSync(path.join(root, 'study.js'), 'utf8');
const ai = fs.readFileSync(path.join(root, 'ai.js'), 'utf8');

assert.equal(manifest.version, '1.17.2');
assert.ok(manifest.permissions.includes('scripting'));
for (const origin of ['https://chat.openai.com/*','https://perplexity.ai/*','https://www.chatgpt.com/*','https://www.claude.ai/*']) {
  assert.ok(manifest.optional_host_permissions.includes(origin), `manifest allows requested alias ${origin}`);
}
assert.match(background, /function providerForUrl\(rawUrl\)[\s\S]*host\.endsWith\('\.' \+ allowed\)/);
assert.match(background, /chrome\.tabs\.onUpdated\.addListener/);
assert.match(background, /target: \{ tabId, frameIds: \[0\] \}[\s\S]*world: 'ISOLATED'/);
assert.match(background, /webBridgeInjectionCache/);
assert.match(background, /YT_WEB_AI_V10_STATUS/);
assert.match(background, /async function waitForWebAIReady\(provider, timeoutMs = 18000\)/);
assert.match(background, /const transient = new Set\(\['loading', 'page_loading', 'bridge_loading'\]\)/);
assert.doesNotMatch(background, /YT_WEB_AI_V9_STATUS/);
assert.match(background, /site_load_failed/);
assert.match(adapter, /__YT_SUBTITLE_AI_BRIDGE_V10__/);
assert.match(adapter, /const provider = PROVIDER_BY_HOST\[currentHost\] \|\| Object\.entries/);
assert.match(adapter, /function candidateSignature\(candidates\)/);
assert.match(adapter, /draftState = value \? `nonempty:/, 'a cleared draft changes the passive editor snapshot and allows one fresh probe');
assert.match(adapter, /let statusPromise = null/);
assert.match(adapter, /sameFailedSnapshot/);
assert.match(adapter, /maxHydrationGrace = 90000/);
assert.doesNotMatch(adapter, /chrome\.permissions\./, 'permissions API belongs in the service worker, not the content script');
assert.match(study, /webStatusRuns = new Map/);
assert.match(study, /maxWaitMs = 90000/);
assert.match(study, /'bridge_error', 'error'\]\.includes\(state\)/);
assert.doesNotMatch(study, /state === 'editor_not_found' && attempt >= 1/);
assert.match(ai, /https:\/\/chat\.openai\.com\/\*/);
assert.match(ai, /https:\/\/perplexity\.ai\/\*/);
console.log('web-ai-connection-regression: all assertions passed');
