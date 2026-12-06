import test from 'node:test';
import assert from 'node:assert/strict';
import { containsExactProductCode, decideExactMatch } from '../src/exact-match.mjs';

test('商品编号必须按完整 token 精确匹配', () => {
  assert.equal(containsExactProductCode('A6103 纯水湿巾 A6103 60', 'A6103'), true);
  assert.equal(containsExactProductCode('A61030 其他商品', 'A6103'), false);
  assert.equal(containsExactProductCode('XA6103 其他商品', 'A6103'), false);
});
test('零结果和多个结果均禁止匹配', () => {
  assert.equal(decideExactMatch([], 'A6103').reason, 'SEARCH_RESULT_ZERO');
  assert.equal(
    decideExactMatch(['A6103 商品', 'A6103 商品副本'], 'A6103').reason,
    'SEARCH_RESULT_AMBIGUOUS',
  );
});

test('唯一且精确的结果才 MATCHED', () => {
  assert.deepEqual(decideExactMatch(['A6103 商品'], 'A6103'), {
    matched: true,
    reason: '',
    index: 0,
  });
});
