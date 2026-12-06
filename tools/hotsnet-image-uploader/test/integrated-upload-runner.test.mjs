import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RunStore } from '../src/run-store.mjs';
import { SkipItemError } from '../src/errors.mjs';
import { runBatch, selectResumeItems } from '../src/runner.mjs';

async function runScenario(t, changes = {}) {
  const runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'hotsnet-inline-runner-'));
  t.after(() => fs.rm(runtimeRoot, { recursive: true, force: true }));
  const imagePath = path.join(runtimeRoot, 'CO1001.png');
  await fs.writeFile(imagePath, 'synthetic-image-for-fake-adapter');
  const size = (await fs.stat(imagePath)).size;
  const store = await RunStore.create({ runtimeRoot, mode: 'upload', sourceManifest: '', preflight: {}, limit: 1 });
  const item = { index: 0, productCode: 'CO1001', imagePath, status: 'PENDING', saveAttempted: false, saveAttemptCount: 0 };
  store.setItems([item]);
  await store.save();
  const calls = { search: 0, open: 0, code: 0, input: 0, bind: 0, save: 0, verify: 0 };
  const adapter = {
    searchProduct: async () => {
      calls.search += 1;
      return changes.search ?? { matched: true, reason: '', rowCount: 1 };
    },
    openMatchedProduct: async () => { calls.open += 1; },
    assertEditProductCode: async () => {
      calls.code += 1;
      if (changes.codeMismatchAt === calls.code) throw new SkipItemError('编辑页商品编号不一致', 'PRODUCT_CODE_MISMATCH');
      return 'CO1001';
    },
    assertMainImageInput: async () => {
      calls.input += 1;
      if (changes.inputMissing) throw new SkipItemError('主图文件输入框不存在');
      return {};
    },
    getCurrentEditImageUrl: async () => '',
    bindMainImage: async () => {
      calls.bind += 1;
      return changes.binding ?? { files: [{ name: 'CO1001.png', size, type: 'image/png' }] };
    },
    saveOnce: async () => { calls.save += 1; return { accepted: true }; },
    verifySavedImage: async () => {
      calls.verify += 1;
      return changes.verification ?? { verified: true, imageUrl: 'https://example.invalid/image.png' };
    },
    screenshot: async () => '',
  };
  const result = await runBatch({ adapter, store, mode: 'upload', items: [item] });
  return { calls, item: result.items[0] };
}

test('inline exact review continues to one bind, one save, and verification in the same item', async (t) => {
  const { calls, item } = await runScenario(t);
  assert.equal(item.status, 'SUCCESS');
  assert.deepEqual({ search: calls.search, open: calls.open, code: calls.code, bind: calls.bind, save: calls.save },
    { search: 1, open: 1, code: 2, bind: 1, save: 1 });
  assert.equal(item.saveAttempted, true);
  assert.equal(item.saveAttemptCount, 1);
  assert.ok(item.matchedAt);
});

for (const [reason, rowCount] of [
  ['SEARCH_RESULT_ZERO', 0],
  ['SEARCH_RESULT_AMBIGUOUS', 2],
  ['SEARCH_RESULT_NOT_EXACT', 1],
]) {
  test(`${reason} skips without binding or saving`, async (t) => {
    const { calls, item } = await runScenario(t, { search: { matched: false, reason, rowCount } });
    assert.equal(item.status, 'SKIPPED');
    assert.equal(item.saveAttempted, false);
    assert.equal(calls.open, 0);
    assert.equal(calls.bind, 0);
    assert.equal(calls.save, 0);
  });
}

test('edit code mismatch or missing image input cannot bind or save', async (t) => {
  for (const changes of [{ codeMismatchAt: 1 }, { inputMissing: true }]) {
    const { calls, item } = await runScenario(t, changes);
    assert.equal(item.status, 'SKIPPED');
    assert.equal(item.saveAttempted, false);
    assert.equal(calls.bind, 0);
    assert.equal(calls.save, 0);
  }
});

test('wrong bound file and pre-save code drift cannot save', async (t) => {
  for (const files of [
    [],
    [{ name: 'wrong.png', size: 30, type: 'image/png' }],
    [{ name: 'CO1001.png', size: 1, type: 'image/png' }],
    [{ name: 'CO1001.png', size: 30, type: 'image/jpeg' }],
  ]) {
    const { calls, item } = await runScenario(t, { binding: { files } });
    assert.equal(item.saveAttempted, false);
    assert.equal(calls.save, 0);
  }
  const drift = await runScenario(t, { codeMismatchAt: 2 });
  assert.equal(drift.calls.code, 2);
  assert.equal(drift.item.saveAttempted, false);
  assert.equal(drift.calls.save, 0);
});

test('uncertain verification remains SAVED_UNVERIFIED and is excluded from resume', async (t) => {
  const { calls, item } = await runScenario(t, { verification: { verified: false, missingEvidence: ['CDN uncertain'] } });
  assert.equal(item.status, 'SAVED_UNVERIFIED');
  assert.equal(item.saveAttempted, true);
  assert.equal(item.saveAttemptCount, 1);
  assert.equal(calls.save, 1);
  assert.deepEqual(selectResumeItems([item]), []);
});
