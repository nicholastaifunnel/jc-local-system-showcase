import { STATUSES } from './constants.mjs';

export const DEFAULT_VISUAL_SIMILARITY_THRESHOLD = 0.8;

export function evaluatePostSaveEvidence(evidence, options = {}) {
  const threshold =
    options.visualSimilarityThreshold ?? DEFAULT_VISUAL_SIMILARITY_THRESHOLD;
  const listMatched = evidence.listMatched === true;
  const imageLoaded =
    evidence.imageComplete === true && Number(evidence.naturalWidth ?? 0) > 0;
  const hasImageUrl = Boolean(evidence.imageUrl);
  const visualMatched =
    Number.isFinite(evidence.visualSimilarity) &&
    evidence.visualSimilarity >= threshold;
  const verified = listMatched && imageLoaded && hasImageUrl && visualMatched;

  const missingEvidence = [];
  if (!listMatched) missingEvidence.push('商品列表没有唯一精确匹配');
  if (!hasImageUrl) missingEvidence.push('保存后主图 URL 为空');
  if (!imageLoaded) missingEvidence.push('主图未达到 complete=true 且 naturalWidth>0');
  if (!visualMatched) missingEvidence.push('主图与本地上传图的视觉相似度不足');

  return {
    ...evidence,
    verified,
    status: verified ? STATUSES.SUCCESS : STATUSES.SAVED_UNVERIFIED,
    visualSimilarityThreshold: threshold,
    successTextObserved: evidence.successTextObserved === true,
    missingEvidence,
  };
}

export async function retryPostSaveVerification(inspectAttempt, options = {}) {
  const attempts = options.attempts ?? 4;
  const delayMs = options.delayMs ?? 1_500;
  const wait = options.wait ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  let lastEvidence = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const rawEvidence = await inspectAttempt(attempt);
    lastEvidence = evaluatePostSaveEvidence(
      { ...rawEvidence, verificationAttempts: attempt },
      options,
    );
    if (lastEvidence.verified) return lastEvidence;
    if (lastEvidence.nonRetryable) return lastEvidence;
    if (attempt < attempts) await wait(delayMs);
  }
  return lastEvidence;
}
