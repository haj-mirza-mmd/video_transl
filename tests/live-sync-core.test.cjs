const assert = require('node:assert/strict');
global.window = global;
require('../live-sync-core.js');
const sync = global.YTS_LIVE_SYNC;
assert.ok(sync, 'sync API is exported');

const cues = [
  { start: 0, end: 2, text: 'first' },
  { start: 3, end: 5, text: 'second' },
  { start: 6, end: 8, text: 'third' },
];
assert.equal(sync.findActiveCue(cues, 1), 0);
assert.equal(sync.findActiveCue(cues, 2), -1, 'cue end is exclusive');
assert.equal(sync.findActiveCue(cues, 4), 1);
assert.equal(sync.findActiveCue(cues, 9), -1);
assert.equal(sync.firstCueAtOrAfter(cues, 2.5), 1, 'gap resolves to next cue');
assert.equal(sync.firstCueAtOrAfter(cues, 4), 1, 'active cue wins');
assert.equal(sync.isTranslatedAt(cues, ['A', null, 'C'], 1), true);
assert.equal(sync.isTranslatedAt(cues, ['A', null, 'C'], 2.5), false, 'gap waits for next cue');
assert.equal(sync.isTranslatedAt(cues, ['A', 'B', 'C'], 99), true, 'after last cue no wait');

const overlapping = [
  { start: 0, end: 100, text: 'long overlapping cue' },
  { start: 10, end: 20, text: 'short cue' },
  { start: 30, end: 40, text: 'another short cue' },
];
assert.equal(sync.findActiveCue(overlapping, 50), 0, 'older long cue remains active after newer cues ended');
assert.equal(sync.findActiveCue(overlapping, 35), 2, 'right-most active overlapping cue wins');
assert.equal(sync.findActiveCue(overlapping, 101), -1);

const mutable = [{ start: 0, end: 1, text: 'live cue' }];
assert.equal(sync.findActiveCue(mutable, 2), -1);
mutable[0].end = 3;
sync.invalidate(mutable);
assert.equal(sync.findActiveCue(mutable, 2), 0, 'index invalidation tracks changing live cue end');
mutable[0].end = 1.5;
sync.invalidate(mutable);
assert.equal(sync.findActiveCue(mutable, 2), -1, 'same-length cue mutation must invalidate max-end index');
mutable[0].end = 3;
sync.invalidate(mutable);
assert.equal(sync.findActiveCue(mutable, 2), 0, 'same-length cue extension is reflected after invalidation');
mutable.push({ start: 3, end: 4, text: 'next' });
assert.equal(sync.findActiveCue(mutable, 3.5), 1, 'index rebuilds after append');

assert.equal(sync.isSeekSettled(10.02, 10, false, 0.05), true);
assert.equal(sync.isSeekSettled(10.02, 10, true, 0.05), false);
assert.equal(sync.isSeekSettled(11, 10, false, 0.05), false);

const fpA = sync.fingerprint([{ start: 0, end: 1, text: 'café' }]);
const fpB = sync.fingerprint([{ start: 0, end: 1, text: 'cafe\u0301' }]);
const fpC = sync.fingerprint([{ start: 0, end: 1, text: 'different' }]);
const fpD = sync.fingerprint([{ start: 0.1, end: 1, text: 'café' }]);
assert.equal(fpA, fpB, 'Unicode NFC normalized before fingerprinting');
assert.notEqual(fpA, fpC, 'same cue count but different text has different fingerprint');
assert.notEqual(fpA, fpD, 'different timecode has different fingerprint');

console.log('live-sync-core: all assertions passed');
