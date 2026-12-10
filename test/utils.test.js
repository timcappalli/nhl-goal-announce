import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getOrdinal, timeToSpeech, checkTimeZoneString, getLocalDate } from '../utils.js';

test('getOrdinal', () => {
  const cases = { 1: 'st', 2: 'nd', 3: 'rd', 4: 'th', 11: 'th', 12: 'th', 13: 'th', 21: 'st', 22: 'nd', 23: 'rd', 101: 'st', 111: 'th' };
  for (const [n, ord] of Object.entries(cases)) {
    assert.equal(getOrdinal(Number(n)), ord, `ordinal of ${n}`);
  }
});

test('timeToSpeech (raw, the default)', () => {
  assert.equal(timeToSpeech('05:00'), '5 minutes');
  assert.equal(timeToSpeech('00:15'), '15 seconds');
  assert.equal(timeToSpeech('01:00'), '1 minute');
  assert.equal(timeToSpeech('00:01'), '1 second');
  assert.equal(timeToSpeech('12:03'), '12:03');
  assert.equal(timeToSpeech(null), '');
  assert.equal(timeToSpeech('garbage'), 'garbage');
});

test('checkTimeZoneString', () => {
  assert.equal(checkTimeZoneString('America/New_York'), true);
  assert.equal(checkTimeZoneString('Not/AZone'), false);
});

test('getLocalDate returns YYYY-MM-DD', () => {
  assert.match(getLocalDate('America/New_York'), /^\d{4}-\d{2}-\d{2}$/);
});
