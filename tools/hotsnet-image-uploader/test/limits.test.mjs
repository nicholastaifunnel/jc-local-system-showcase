import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_UPLOAD_ITEMS } from '../src/constants.mjs';

test('real uploader child batch limit remains 10', () => {
  assert.equal(MAX_UPLOAD_ITEMS, 10);
});
