import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePostSaveEvidence,
  retryPostSaveVerification,
} from '../src/verification-model.mjs';
import { STATUSES } from '../src/constants.mjs';

function successfulEvidence(overrides = {}) {
  return {
    listMatched: true,
    imageUrl: 'https://cdn.example.test/product.jpg',
    imageComplete: true,
    naturalWidth: 300,
    visualSimilarity: 0.95,
    successTextObserved: false,
    ...overrides,
  };
}

test('成功提示未捕获，但列表图片证据完整时仍判定 SUCCESS', () => {
  const result = evaluatePostSaveEvidence(successfulEvidence());
  assert.equal(result.successTextObserved, false);
  assert.equal(result.verified, true);
  assert.equal(result.status, STATUSES.SUCCESS);
});

test('图片 URL 不变但视觉内容已匹配时仍判定 SUCCESS', () => {
  const result = evaluatePostSaveEvidence(
    successfulEvidence({ urlChanged: false, beforeImageUrl: 'https://cdn.example.test/product.jpg' }),
  );
  assert.equal(result.verified, true);
});

test('原图 URL 为空不阻止保存后图片验证', () => {
  const result = evaluatePostSaveEvidence(successfulEvidence({ beforeImageUrl: '' }));
  assert.equal(result.verified, true);
});

test('CDN 延迟后在有限重试内成功', async () => {
  const result = await retryPostSaveVerification(
    async (attempt) =>
      attempt < 3
        ? successfulEvidence({ imageComplete: false, naturalWidth: 0, visualSimilarity: undefined })
        : successfulEvidence(),
    { attempts: 4, delayMs: 1, wait: async () => {} },
  );
  assert.equal(result.verified, true);
  assert.equal(result.verificationAttempts, 3);
});

test('证据不足时返回 SAVED_UNVERIFIED', () => {
  const result = evaluatePostSaveEvidence(
    successfulEvidence({ imageComplete: false, naturalWidth: 0, visualSimilarity: 0.2 }),
  );
  assert.equal(result.status, STATUSES.SAVED_UNVERIFIED);
  assert.equal(result.verified, false);
});

test('保存后搜索不唯一属于非重试证据，立即停止验证', async () => {
  let calls = 0;
  const result = await retryPostSaveVerification(
    async () => {
      calls += 1;
      return { listMatched: false, nonRetryable: true };
    },
    { attempts: 4, delayMs: 1, wait: async () => {} },
  );
  assert.equal(calls, 1);
  assert.equal(result.status, STATUSES.SAVED_UNVERIFIED);
});
