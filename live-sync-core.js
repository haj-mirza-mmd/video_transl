/* Pure, indexed media synchronization primitives shared by content.js and tests. */
(() => {
  'use strict';

  const intervalIndexes = new WeakMap();

  function buildIntervalIndex(cues) {
    const n = cues.length;
    let size = 1;
    while (size < n) size <<= 1;
    const maxEnd = new Float64Array(size * 2);
    maxEnd.fill(-Infinity);
    for (let i = 0; i < n; i++) maxEnd[size + i] = Number(cues[i].end);
    for (let i = size - 1; i > 0; i--) maxEnd[i] = Math.max(maxEnd[i * 2], maxEnd[i * 2 + 1]);
    const index = { length: n, size, maxEnd };
    intervalIndexes.set(cues, index);
    return index;
  }

  function getIntervalIndex(cues) {
    const cached = intervalIndexes.get(cues);
    return cached && cached.length === cues.length ? cached : buildIntervalIndex(cues);
  }

  // Right-most cue whose start is <= limit and whose end is > time.
  // Max-end pruning avoids scanning old non-overlapping cues and still handles
  // genuinely overlapping subtitle intervals.
  function rightmostActive(index, node, left, right, maxIndex, time) {
    if (left > maxIndex || index.maxEnd[node] <= time) return -1;
    if (left === right) return left;
    const mid = (left + right) >> 1;
    const rightHit = rightmostActive(index, node * 2 + 1, mid + 1, right, maxIndex, time);
    if (rightHit >= 0) return rightHit;
    return rightmostActive(index, node * 2, left, mid, maxIndex, time);
  }

  function findActiveCue(cues, time, earlyTolerance = 0.05) {
    if (!Array.isArray(cues) || !cues.length || !Number.isFinite(Number(time))) return -1;
    const t = Number(time);
    const limit = t + Math.max(0, Number(earlyTolerance) || 0);
    let lo = 0, hi = cues.length - 1, last = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (Number(cues[mid].start) <= limit) { last = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    if (last < 0) return -1;
    const index = getIntervalIndex(cues);
    return rightmostActive(index, 1, 0, index.size - 1, last, t);
  }

  function firstCueAtOrAfter(cues, time, tolerance = 0.02) {
    if (!Array.isArray(cues) || !cues.length || !Number.isFinite(Number(time))) return -1;
    const active = findActiveCue(cues, time, 0.05);
    if (active >= 0) return active;
    const target = Number(time) - Math.max(0, Number(tolerance) || 0);
    let lo = 0, hi = cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (Number(cues[mid].start) < target) lo = mid + 1;
      else hi = mid;
    }
    return lo < cues.length ? lo : -1;
  }

  function isTranslatedAt(cues, translations, time) {
    const index = firstCueAtOrAfter(cues, time);
    if (index < 0) return true;
    const value = translations && translations[index];
    return typeof value === 'string' && value.trim().length > 0;
  }

  function isSeekSettled(currentTime, targetTime, seeking, tolerance = 0.075) {
    if (seeking) return false;
    const current = Number(currentTime), target = Number(targetTime);
    return Number.isFinite(current) && Number.isFinite(target) && Math.abs(current - target) <= tolerance;
  }

  // Four independent 32-bit lanes provide a compact 128-bit non-cryptographic
  // content fingerprint. It is used for cache identity, not security/authentication.
  function fingerprint(cues) {
    const seeds = [2166136261, 2246822519, 3266489917, 668265263];
    const primes = [16777619, 3266489917, 668265263, 2246822519];
    const hashes = seeds.slice();
    for (const cue of (cues || [])) {
      const start = Math.round(Number(cue.start || 0) * 1000);
      const end = Math.round(Number(cue.end || 0) * 1000);
      const text = String(cue.text || '').normalize('NFC').replace(/\r\n?/g, '\n').trim();
      const row = `${start}|${end}|${text}\n`;
      for (let i = 0; i < row.length; i++) {
        const code = row.charCodeAt(i);
        for (let lane = 0; lane < 4; lane++) {
          hashes[lane] ^= code + lane * 17;
          hashes[lane] = Math.imul(hashes[lane], primes[lane]);
          hashes[lane] ^= hashes[lane] >>> (13 + lane);
        }
      }
    }
    return hashes.map((h) => (h >>> 0).toString(16).padStart(8, '0')).join('');
  }

  const api = Object.freeze({
    findActiveCue,
    firstCueAtOrAfter,
    isTranslatedAt,
    isSeekSettled,
    fingerprint,
    invalidate(cues) { if (cues && typeof cues === 'object') intervalIndexes.delete(cues); },
  });
  if (typeof window !== 'undefined') window.YTS_LIVE_SYNC = api;
  if (typeof globalThis !== 'undefined') globalThis.YTS_LIVE_SYNC = api;
})();
