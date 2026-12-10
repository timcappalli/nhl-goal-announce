import { test } from 'node:test';
import assert from 'node:assert/strict';

// TIME_ANNOUNCE is read when utils.js loads, so set it before importing (each test file runs in its own process)
process.env.TIME_ANNOUNCE = 'human';
const { timeToSpeech } = await import('../utils.js');

test('timeToSpeech (human)', () => {
  assert.equal(timeToSpeech('12:03'), '12 oh 3');
  assert.equal(timeToSpeech('12:34'), '12 34');
  assert.equal(timeToSpeech('05:00'), '5 minutes');
  assert.equal(timeToSpeech('00:15'), '15 seconds');
});
