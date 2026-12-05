const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'ai.js'), 'utf8');
assert.match(source, /const AI_NANO_SUPPORTED_LANGS = new Set\(\['de', 'en', 'es', 'fr', 'ja'\]\)/);
assert.match(source, /if \(!languageCheck\.supported\)/);
assert.match(source, /unsupported_language/);
assert.match(source, /زبان‌های پشتیبانی‌شده: آلمانی، انگلیسی، اسپانیایی، فرانسوی و ژاپنی/);
assert.doesNotMatch(source, /expectedOutputs: \[\{ type: 'text', languages: \[outputCode\] \}\][\s\S]{0,150}return \{\s*expectedInputs/);
console.log('nano-language-guard: all assertions passed');

const vm = require('node:vm');
const start = source.indexOf('const AI_NANO_SUPPORTED_LANGS');
const end = source.indexOf('// این تابع وضعیت واقعی مدل را', start);
const sandbox = {};
vm.runInNewContext(source.slice(start, end) + '\nthis.options = aiNanoOptions;', sandbox);
assert.equal(sandbox.options('en', 'fa').supported, false, 'English-to-Persian is rejected before calling Chrome Prompt API');
assert.equal(sandbox.options('ja', 'en').supported, true, 'supported language pairs remain available');
