import {
  SHORT_NAME_V2_MAX_LENGTH,
  SHORT_NAME_V2_REASON_CODES,
  type ShortNameV2ReasonCode,
} from '@/lib/short-name-v2/rules';
import type { ShortNameFact, ShortNameV2Input } from '@/lib/short-name-v2/input';

export type ShortNameV2QualityStatus = 'PASS' | 'REVIEW' | 'FAIL';
export type ShortNameV2QualityDisposition = 'PASS' | 'CORRECTIVE_RETRY' | 'WARNING_ACCEPT' | 'FINAL_FAIL';

export interface ParsedShortNameV2Candidate {
  shortName: string;
  raw: string;
  status: ShortNameV2QualityStatus;
  reasonCodes: ShortNameV2ReasonCode[];
}

export interface ShortNameV2QualityResult {
  status: ShortNameV2QualityStatus;
  shortName: string | null;
  reasonCodes: ShortNameV2ReasonCode[];
  missingFacts: ShortNameFact[];
  inputHash?: string;
  /** Execution policy derived by classifyV2QualityDisposition. */
  disposition?: ShortNameV2QualityDisposition;
}

export interface ShortNameV2QualityOptions {
  finishReason?: string | null;
  /** Only compare candidates inside a caller-established, trusted SKU group. */
  peers?: Array<{ shortName: string; inputHash?: string; sourceGroupKey?: string }>;
  sourceGroupKey?: string;
  /** 1-based attempt number; semantic retry is allowed only once. */
  attemptCount?: number;
  maxAttempts?: number;
}

const ANALYSIS_PATTERN = /(?:analysis|reasoning|步骤|分析|思考过程|最终短名|最终答案|根据规则|商品原始名称|资料不足|请输入|说明如下|下面是)/i;
const MARKDOWN_PATTERN = /```|^\s*#{1,6}\s|^\s*[-*]\s|^\s*\[[^\]]+\]\(/;
const HIGH_RISK_ROLE_PATTERN = /(?:咖啡猫|灰兔子|米菲兔|加菲猫|史努比|比卡丘|随机)/;
const CANDIDATE_DIMENSION_PATTERN = /\d+(?:\.\d+)?(?:\s*[*×xX]\s*\d+(?:\.\d+)?\s*)+(?:cm|mm|ml|m)?/gi;
const CANDIDATE_MODEL_PATTERN = /(?:\b[A-Z]{1,6}[-－]?\d{2,6}\b|\b[A-Z]\d{1,3}\b|\b\d{1,3}#款)/gi;

function uniqueReasonCodes(codes: ShortNameV2ReasonCode[]): ShortNameV2ReasonCode[] {
  return [...new Set(codes)];
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function canonicalForCompare(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[\u00a0\s]+/gu, '')
    .replace(/[×x]/g, '*')
    .replace(/(cm|mm|ml)(?![a-z])/g, (unit) => unit.toUpperCase());
}

export function normalizeShortNameEvidence(value: string): string {
  return canonicalForCompare(value);
}

function containsEvidence(candidate: string, fact: ShortNameFact): boolean {
  const actual = canonicalForCompare(candidate);
  const expected = canonicalForCompare(fact.value);
  if (!expected) return true;
  if (actual.includes(expected)) return true;

  // A bracketed variant can be a complete descriptive phrase containing
  // several independent facts. Requiring the whole phrase would reject a
  // concise, faithful candidate; the individual model/quantity facts are
  // checked separately below.
  if (fact.kind === 'variant' && /[()（）/+,，、]/.test(fact.value)) return true;
  return false;
}

function isDiscriminatingFact(fact: ShortNameFact): boolean {
  if (fact.evidenceClass !== 'HARD_PRESERVE_FACT') return false;
  if (fact.confidence !== 'high') return false;
  if (fact.sourceField === 'confirmed') return true;
  if (fact.kind === 'model' || fact.kind === 'sku' || fact.kind === 'dimension' || fact.kind === 'year' || fact.kind === 'condition') return true;
  if (fact.kind === 'unit') return true;
  if (fact.kind === 'variant') {
    return fact.value.length <= 16 && !/[()（）/+,，、]/.test(fact.value);
  }
  if (fact.kind === 'quantity') {
    // “1本/1个” is usually the unit of the item itself, not the SKU
    // discriminator. Larger or content-specific quantities are evidence.
    return !/^1(?:\.0)?(?:本|个|件|只)$/.test(fact.value);
  }
  return false;
}

function selectedFactsForCheck(input: ShortNameV2Input): ShortNameFact[] {
  const selected = input.selectedFacts.filter(isDiscriminatingFact);
  // A quantity embedded in a selected SKU option (for example
  // “黑豆H7(1000粒补充装)”) is more specific than a broad title quantity
  // (“每格330粒”). When both are present, require the option quantity and do
  // not reject a faithful candidate for omitting the broad title quantity.
  const optionQuantities = selected.filter((fact) => {
    if (fact.kind !== 'quantity') return false;
    const raw = input.raw[fact.sourceField === 'confirmed' ? 'spec' : fact.sourceField];
    const escaped = fact.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`[【\\[（(][^】\\]）)]*${escaped}[^】\\]）)]*[】\\]）)]`, 'iu').test(raw);
  });
  if (optionQuantities.length > 0) {
    return selected.filter((fact) => fact.kind !== 'quantity').concat(optionQuantities);
  }
  return selected;
}

function mapInputAmbiguity(code: string): ShortNameV2ReasonCode | null {
  if (code === 'INPUT_EMPTY' || code === 'INPUT_FRAGMENT') return SHORT_NAME_V2_REASON_CODES.INPUT_INCOMPLETE;
  if (code === 'SALES_UNIT_AMBIGUOUS') return SHORT_NAME_V2_REASON_CODES.SALES_UNIT_REVIEW;
  if (code === 'ROLE_NOT_EVIDENCED') return SHORT_NAME_V2_REASON_CODES.ROLE_NOT_EVIDENCED;
  if (code === 'CONFLICTING_DIMENSION_EVIDENCE') return SHORT_NAME_V2_REASON_CODES.INPUT_INCOMPLETE;
  return null;
}

function isStrictObjectCandidate(raw: string): { parsed?: Record<string, unknown>; reasons: ShortNameV2ReasonCode[] } {
  const reasons: ShortNameV2ReasonCode[] = [];
  const value = raw.trim();
  if (!value) return { reasons: [SHORT_NAME_V2_REASON_CODES.EMPTY_CANDIDATE] };
  if (value.includes('\n') || value.includes('\r')) reasons.push(SHORT_NAME_V2_REASON_CODES.JSON_NOT_SINGLE_LINE);
  if (MARKDOWN_PATTERN.test(value) || ANALYSIS_PATTERN.test(value)) reasons.push(SHORT_NAME_V2_REASON_CODES.MARKDOWN_OR_ANALYSIS);
  let parsed: Record<string, unknown> | undefined;
  try {
    const result: unknown = JSON.parse(value);
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      reasons.push(SHORT_NAME_V2_REASON_CODES.INVALID_JSON);
    } else {
      parsed = result as Record<string, unknown>;
    }
  } catch {
    reasons.push(SHORT_NAME_V2_REASON_CODES.INVALID_JSON);
  }
  if (parsed) {
    const keys = Object.keys(parsed);
    if (keys.length !== 1 || keys[0] !== 'shortName') reasons.push(SHORT_NAME_V2_REASON_CODES.JSON_EXTRA_KEYS);
    if (!('shortName' in parsed)) reasons.push(SHORT_NAME_V2_REASON_CODES.JSON_MISSING_FIELD);
    if ('shortName' in parsed && typeof parsed.shortName !== 'string') reasons.push(SHORT_NAME_V2_REASON_CODES.JSON_MISSING_FIELD);
  }
  return { parsed, reasons: uniqueReasonCodes(reasons) };
}

/** Strict V2 parser. Unlike the legacy parser this does not accept plain text or short_name. */
export function parseShortNameV2Candidate(raw: string): ParsedShortNameV2Candidate {
  const value = typeof raw === 'string' ? raw.trim() : '';
  const checked = isStrictObjectCandidate(value);
  const candidate = typeof checked.parsed?.shortName === 'string' ? checked.parsed.shortName.trim() : '';
  const reasons = [...checked.reasons];
  if (checked.parsed && typeof checked.parsed.shortName === 'string' && !candidate) reasons.push(SHORT_NAME_V2_REASON_CODES.EMPTY_CANDIDATE);
  if (candidate && codePointLength(candidate) > SHORT_NAME_V2_MAX_LENGTH) reasons.push(SHORT_NAME_V2_REASON_CODES.UNSAFE_LENGTH);
  if (candidate && /\|/.test(candidate)) reasons.push(SHORT_NAME_V2_REASON_CODES.UNSAFE_SEPARATOR);
  if (candidate && /--/.test(candidate)) reasons.push(SHORT_NAME_V2_REASON_CODES.UNSAFE_SEPARATOR);
  if (candidate && (MARKDOWN_PATTERN.test(candidate) || ANALYSIS_PATTERN.test(candidate))) reasons.push(SHORT_NAME_V2_REASON_CODES.MARKDOWN_OR_ANALYSIS);
  if (candidate && !candidate.trim()) reasons.push(SHORT_NAME_V2_REASON_CODES.EMPTY_CANDIDATE);
  const unique = uniqueReasonCodes(reasons);
  const status: ShortNameV2QualityStatus = candidate && unique.length === 0 ? 'PASS' : candidate ? 'FAIL' : 'REVIEW';
  return { shortName: candidate, raw: value, status, reasonCodes: unique };
}

function hasExplicitRandom(input: ShortNameV2Input): boolean {
  return input.facts.some((fact) => fact.kind === 'condition' && /^(?:随机|盲盒|混发|均发)$/.test(fact.value));
}

function hasSupplierPackagingOnly(input: ShortNameV2Input): boolean {
  return input.ambiguities.some((ambiguity) => ambiguity.code === 'SALES_UNIT_AMBIGUOUS')
    || input.facts.some((fact) => fact.evidenceClass === 'PROCUREMENT_PACKAGING');
}

function hasInventedDimensionUnit(candidate: string, input: ShortNameV2Input): boolean {
  const selectedDimensions = input.selectedFacts.filter((fact) => fact.kind === 'dimension' && fact.confidence === 'high');
  if (selectedDimensions.length === 0) return false;
  const candidateDimensions = candidate.match(CANDIDATE_DIMENSION_PATTERN) ?? [];
  return selectedDimensions.some((fact) => {
    const expected = canonicalForCompare(fact.value).replace(/(?:cm|mm|ml|m)$/i, '');
    const expectedHasUnit = /(?:cm|mm|ml|m)$/i.test(canonicalForCompare(fact.value));
    if (expectedHasUnit) return false;
    return candidateDimensions.some((dimension) => {
      const normalized = canonicalForCompare(dimension);
      return normalized.startsWith(expected) && /(?:cm|mm|ml|m)$/i.test(normalized);
    });
  });
}

function inventedSalesPack(candidate: string, input: ShortNameV2Input): boolean {
  if (!hasSupplierPackagingOnly(input)) return false;
  if (!/\d+(?:\.\d+)?\s*(?:粒|张|页|本|支|个|件|只|色|盒|套|包|卷|方瓶|外盒|瓶|cm|mm|ml|m)/iu.test(candidate)) return false;
  const procurement = input.facts
    .filter((fact) => fact.evidenceClass === 'PROCUREMENT_PACKAGING')
    .map((fact) => fact.value)
    .join(' ');
  const source = canonicalForCompare(procurement);
  const candidateText = canonicalForCompare(candidate);
  const mentions = candidate.match(/\d+(?:\.\d+)?\s*(?:粒|张|页|本|支|个|件|只|色|盒|套|包|卷|瓶|方瓶|外盒)(?:装|起批)?/giu) ?? [];
  const procurementTokens = [
    ...source.matchAll(/\d+(?:\.\d+)?(?:粒|张|页|本|支|个|件|只|色|盒|套|包|卷|瓶|方瓶|外盒)/giu),
  ].map((match) => match[0]);
  return mentions.some((mention) => {
    const token = canonicalForCompare(mention.replace(/(?:装|起批)$/u, ''));
    return procurementTokens.some((sourceToken) => canonicalForCompare(sourceToken) === token)
      || candidateText.includes(token) && /(?:装|起批)/u.test(mention);
  });
}

function missingExplicitRole(candidate: string, input: ShortNameV2Input): boolean {
  if (!input.ambiguities.some((ambiguity) => ambiguity.code === 'ROLE_NOT_EVIDENCED')) return false;
  const evidence = `${input.cleaned.name} ${input.cleaned.color} ${input.cleaned.spec}`;
  return HIGH_RISK_ROLE_PATTERN.test(candidate) && !HIGH_RISK_ROLE_PATTERN.test(evidence);
}

function candidateUsesFragment(candidate: string, input: ShortNameV2Input): boolean {
  const fragments = input.facts.filter((fact) => fact.evidenceClass === 'FRAGMENT');
  if (fragments.length === 0) return false;
  const normalizedCandidate = canonicalForCompare(candidate);
  return fragments.some((fragment) => {
    const value = canonicalForCompare(fragment.value);
    return Boolean(value) && normalizedCandidate.includes(value);
  });
}

function hasSelectedModelContradiction(candidate: string, input: ShortNameV2Input): boolean {
  const selectedModels = input.selectedFacts
    .filter((fact) => fact.evidenceClass === 'HARD_PRESERVE_FACT' && (fact.kind === 'model' || fact.kind === 'sku'))
    .map((fact) => canonicalForCompare(fact.value));
  if (selectedModels.length === 0) return false;
  const outputModels = (candidate.match(CANDIDATE_MODEL_PATTERN) ?? []).map((model) => canonicalForCompare(model));
  return outputModels.some((model) => !selectedModels.includes(model));
}

function hasInventedRoleOutput(candidate: string, input: ShortNameV2Input): boolean {
  if (!input.ambiguities.some((ambiguity) => ambiguity.code === 'ROLE_NOT_EVIDENCED')) return false;
  if (missingExplicitRole(candidate, input)) return true;
  const evidence = canonicalForCompare(`${input.cleaned.name} ${input.cleaned.color} ${input.cleaned.spec}`);
  const segments = candidate.split(/[-+/、，,\s]+/u).map((segment) => segment.trim()).filter(Boolean);
  return segments.some((segment) => /[\p{Script=Han}]/u.test(segment)
    && segment.length >= 2
    && !evidence.includes(canonicalForCompare(segment))
    && !/^(?:款|色|版|装|本|册|页|个|件)$/u.test(segment));
}

function sameTrustedGroup(peer: { sourceGroupKey?: string }, options: ShortNameV2QualityOptions): boolean {
  return Boolean(options.sourceGroupKey && peer.sourceGroupKey && options.sourceGroupKey === peer.sourceGroupKey);
}

function hasTrustedVariantCollision(candidate: string, input: ShortNameV2Input, options: ShortNameV2QualityOptions): boolean {
  const peers = options.peers ?? [];
  return peers.some((peer) => {
    if (!sameTrustedGroup(peer, options)) return false;
    if (peer.inputHash && peer.inputHash === input.inputHash) return false;
    return peer.shortName.trim() === candidate.trim();
  });
}

/**
 * Conservative V2 quality gate. It reports evidence problems; it never edits
 * a candidate, invents a suffix, or mutates an input/product.
 */
export function validateShortNameV2(
  candidateRaw: string,
  input: ShortNameV2Input,
  options: ShortNameV2QualityOptions = {},
): ShortNameV2QualityResult {
  const parsed = parseShortNameV2Candidate(candidateRaw);
  const reasonCodes = [...parsed.reasonCodes];
  if (options.finishReason?.toLowerCase() === 'length') reasonCodes.push(SHORT_NAME_V2_REASON_CODES.FINISH_LENGTH);

  if (!parsed.shortName) {
    const mapped = input.ambiguities.map((ambiguity) => mapInputAmbiguity(ambiguity.code)).filter((code): code is ShortNameV2ReasonCode => Boolean(code));
    const allReasons = uniqueReasonCodes([...reasonCodes, ...mapped]);
    return { status: allReasons.includes(SHORT_NAME_V2_REASON_CODES.FINISH_LENGTH) ? 'FAIL' : 'REVIEW', shortName: null, reasonCodes: allReasons, missingFacts: [], inputHash: input.inputHash };
  }

  const candidate = parsed.shortName;
  const rawMissingFacts = selectedFactsForCheck(input).filter((fact) => !containsEvidence(candidate, fact));
  const collisionForCandidate = hasTrustedVariantCollision(candidate, input, options);
  // A trusted sibling collision is already a warning requiring operator
  // review.  Do not turn a concise candidate that omits a plain colour label
  // into a hard failure solely because the sibling uses that label; model/SKU
  // omissions remain hard facts.
  const missingFacts = collisionForCandidate && rawMissingFacts.every((fact) => fact.kind === 'variant') ? [] : rawMissingFacts;
  if (missingFacts.length > 0) reasonCodes.push(SHORT_NAME_V2_REASON_CODES.FACT_REPLACED);
  if (hasInventedDimensionUnit(candidate, input)) reasonCodes.push(SHORT_NAME_V2_REASON_CODES.UNIT_CHANGED);
  if (!hasExplicitRandom(input) && /随机/.test(candidate)) reasonCodes.push(SHORT_NAME_V2_REASON_CODES.INVENTED_RANDOM);
  if (hasSelectedModelContradiction(candidate, input)) {
    reasonCodes.push(SHORT_NAME_V2_REASON_CODES.MODEL_CONTRADICTION);
    reasonCodes.push(SHORT_NAME_V2_REASON_CODES.FACT_REPLACED);
  }
  if (hasInventedRoleOutput(candidate, input)) {
    reasonCodes.push(SHORT_NAME_V2_REASON_CODES.OUTPUT_ROLE_NOT_EVIDENCED);
  }
  if (inventedSalesPack(candidate, input)) reasonCodes.push(SHORT_NAME_V2_REASON_CODES.OUTPUT_SALES_UNIT_VIOLATION);
  if (candidateUsesFragment(candidate, input)) reasonCodes.push(SHORT_NAME_V2_REASON_CODES.FRAGMENT_USED);
  if (collisionForCandidate) reasonCodes.push(SHORT_NAME_V2_REASON_CODES.POSSIBLE_VARIANT_COLLISION);

  const ambiguityReasons = input.ambiguities.map((ambiguity) => mapInputAmbiguity(ambiguity.code)).filter((code): code is ShortNameV2ReasonCode => Boolean(code));
  reasonCodes.push(...ambiguityReasons);
  const unique = uniqueReasonCodes(reasonCodes);
  const failReasons = new Set<ShortNameV2ReasonCode>([
    SHORT_NAME_V2_REASON_CODES.INVALID_JSON,
    SHORT_NAME_V2_REASON_CODES.JSON_NOT_SINGLE_LINE,
    SHORT_NAME_V2_REASON_CODES.JSON_EXTRA_KEYS,
    SHORT_NAME_V2_REASON_CODES.JSON_MISSING_FIELD,
    SHORT_NAME_V2_REASON_CODES.MARKDOWN_OR_ANALYSIS,
    SHORT_NAME_V2_REASON_CODES.UNSAFE_LENGTH,
    SHORT_NAME_V2_REASON_CODES.UNSAFE_SEPARATOR,
    SHORT_NAME_V2_REASON_CODES.FACT_REPLACED,
    SHORT_NAME_V2_REASON_CODES.MODEL_CONTRADICTION,
    SHORT_NAME_V2_REASON_CODES.UNIT_CHANGED,
    SHORT_NAME_V2_REASON_CODES.INVENTED_RANDOM,
    SHORT_NAME_V2_REASON_CODES.FINISH_LENGTH,
  ]);
  const status: ShortNameV2QualityStatus = unique.some((code) => failReasons.has(code)) ? 'FAIL' : unique.length > 0 ? 'REVIEW' : 'PASS';
  return { status, shortName: candidate, reasonCodes: unique, missingFacts, inputHash: input.inputHash };
}

const warningOnlyReasons = new Set<ShortNameV2ReasonCode>([
  SHORT_NAME_V2_REASON_CODES.INPUT_INCOMPLETE,
  SHORT_NAME_V2_REASON_CODES.SALES_UNIT_REVIEW,
  SHORT_NAME_V2_REASON_CODES.ROLE_NOT_EVIDENCED,
  SHORT_NAME_V2_REASON_CODES.POSSIBLE_VARIANT_COLLISION,
]);

const directFinalFailureReasons = new Set<ShortNameV2ReasonCode>([
  SHORT_NAME_V2_REASON_CODES.EMPTY_CANDIDATE,
  SHORT_NAME_V2_REASON_CODES.INVALID_JSON,
  SHORT_NAME_V2_REASON_CODES.JSON_NOT_SINGLE_LINE,
  SHORT_NAME_V2_REASON_CODES.JSON_EXTRA_KEYS,
  SHORT_NAME_V2_REASON_CODES.JSON_MISSING_FIELD,
  SHORT_NAME_V2_REASON_CODES.MARKDOWN_OR_ANALYSIS,
  SHORT_NAME_V2_REASON_CODES.UNSAFE_LENGTH,
  SHORT_NAME_V2_REASON_CODES.UNSAFE_SEPARATOR,
]);

const correctiveReasons = new Set<ShortNameV2ReasonCode>([
  SHORT_NAME_V2_REASON_CODES.FACT_REPLACED,
  SHORT_NAME_V2_REASON_CODES.MISSING_EXPLICIT_FACT,
  SHORT_NAME_V2_REASON_CODES.MODEL_CONTRADICTION,
  SHORT_NAME_V2_REASON_CODES.OUTPUT_SALES_UNIT_VIOLATION,
  SHORT_NAME_V2_REASON_CODES.OUTPUT_ROLE_NOT_EVIDENCED,
  SHORT_NAME_V2_REASON_CODES.FRAGMENT_USED,
  SHORT_NAME_V2_REASON_CODES.UNIT_CHANGED,
  SHORT_NAME_V2_REASON_CODES.INVENTED_RANDOM,
  SHORT_NAME_V2_REASON_CODES.FINISH_LENGTH,
]);

function qualityFromClassificationInput(
  value: ShortNameV2QualityResult | string,
  input?: ShortNameV2Input,
): ShortNameV2QualityResult {
  if (typeof value !== 'string') return value;
  if (!input) {
    return { status: 'FAIL', shortName: null, reasonCodes: [SHORT_NAME_V2_REASON_CODES.EMPTY_CANDIDATE], missingFacts: [] };
  }
  return validateShortNameV2(value, input);
}

/**
 * Converts the evidence quality report into an execution decision.  Input
 * warnings are intentionally ignored unless the output actually uses the
 * unsafe evidence.  Semantic corrections get one retry, bounded by the
 * existing V1 MAX_ATTEMPTS policy. After the second usable response, remaining
 * semantic issues are warning-accepted for manual editing, not relabeled PASS.
 * Empty, malformed, contaminated or truncated output still cannot be applied.
 */
export function classifyV2QualityDisposition(
  value: ShortNameV2QualityResult | string,
  inputOrOptions?: ShortNameV2Input | ShortNameV2QualityOptions,
  maybeOptions: ShortNameV2QualityOptions = {},
): ShortNameV2QualityDisposition {
  const input = typeof value === 'string' && inputOrOptions && 'cleaned' in inputOrOptions
    ? inputOrOptions as ShortNameV2Input
    : undefined;
  const options = typeof value === 'string'
    ? (input ? maybeOptions : (inputOrOptions as ShortNameV2QualityOptions | undefined) ?? {})
    : (inputOrOptions as ShortNameV2QualityOptions | undefined) ?? {};
  const quality = qualityFromClassificationInput(value, input);
  const reasons = uniqueReasonCodes(quality.reasonCodes);
  const attemptCount = Math.max(1, Number(options.attemptCount ?? 1));
  const maxAttempts = Math.max(1, Number(options.maxAttempts ?? 2));

  // A truncated response is recoverable on the remaining V1 attempt even if
  // the truncated JSON is not parseable. Once the attempt budget is spent it
  // becomes a final failure rather than opening a third call.
  if (reasons.includes(SHORT_NAME_V2_REASON_CODES.FINISH_LENGTH)) {
    return attemptCount < maxAttempts ? 'CORRECTIVE_RETRY' : 'FINAL_FAIL';
  }
  if (!quality.shortName || reasons.some((reason) => directFinalFailureReasons.has(reason))) return 'FINAL_FAIL';
  if (reasons.some((reason) => correctiveReasons.has(reason))) {
    if (attemptCount < maxAttempts) return 'CORRECTIVE_RETRY';
    return attemptCount >= 2 && reasons.every((reason) => correctiveReasons.has(reason) || warningOnlyReasons.has(reason))
      ? 'WARNING_ACCEPT'
      : 'FINAL_FAIL';
  }
  if (reasons.length > 0 && reasons.every((reason) => warningOnlyReasons.has(reason))) return 'WARNING_ACCEPT';
  if (reasons.length === 0) return 'PASS';
  // Unknown quality signals fail closed; they are not silently accepted.
  return 'FINAL_FAIL';
}

function escapedInstructionValue(value: string): string {
  return value.replace(/[\r\n]+/gu, ' ').trim().slice(0, 120);
}

/** Builds a targeted semantic correction instead of a generic retry prompt. */
export function buildV2CorrectionInstruction(
  value: ShortNameV2QualityResult | ShortNameV2ReasonCode[] | ShortNameV2ReasonCode,
  input?: ShortNameV2Input,
): string {
  const reasonCodes = typeof value === 'string' ? [value] : Array.isArray(value) ? value : value.reasonCodes;
  const missingFacts = typeof value === 'string' || Array.isArray(value) ? [] : value.missingFacts;
  const instructions: string[] = [];
  if (reasonCodes.includes(SHORT_NAME_V2_REASON_CODES.SALES_UNIT_REVIEW) || reasonCodes.includes(SHORT_NAME_V2_REASON_CODES.OUTPUT_SALES_UNIT_VIOLATION)) {
    instructions.push('上一条输出把供应商起批/整盒数量当成了直播销售规格。重新生成。不要包含拍N个、按N倍数、起批、整箱/整盒采购数量；只保留商品本身有证据的品类、款式、型号、尺寸等。');
  }
  const missingSku = missingFacts.find((fact) => fact.kind === 'model' || fact.kind === 'sku');
  if (missingSku || reasonCodes.includes(SHORT_NAME_V2_REASON_CODES.MISSING_EXPLICIT_FACT)) {
    const fact = missingSku?.value ?? input?.selectedFacts.find((item) => item.kind === 'model' || item.kind === 'sku')?.value;
    instructions.push(`上一条输出遗漏明确型号${fact ? ` ${escapedInstructionValue(fact)}` : ''}。重新生成时必须保留${fact ? ` ${escapedInstructionValue(fact)}` : '明确型号'}，不得增加其它不存在的型号。`);
  }
  if (reasonCodes.includes(SHORT_NAME_V2_REASON_CODES.FRAGMENT_USED) || reasonCodes.includes(SHORT_NAME_V2_REASON_CODES.INPUT_INCOMPLETE)) {
    const fragment = input?.facts.find((fact) => fact.evidenceClass === 'FRAGMENT')?.value;
    instructions.push(`输入中包含残缺字段。不要使用残缺片段${fragment ? `“${escapedInstructionValue(fragment)}”` : ''}。只依据其它完整事实生成安全短名。`);
  }
  if (reasonCodes.includes(SHORT_NAME_V2_REASON_CODES.OUTPUT_ROLE_NOT_EVIDENCED)) {
    instructions.push('上一条加入了输入没有证据的角色。重新生成，不得猜角色；只有保留原始款号或型号。');
  }
  if (reasonCodes.includes(SHORT_NAME_V2_REASON_CODES.UNIT_CHANGED)) {
    instructions.push('上一条改写或补充了输入中的尺寸/单位。重新生成，只能保留原文已有单位和数值，不得换算或补单位。');
  }
  if (reasonCodes.includes(SHORT_NAME_V2_REASON_CODES.FACT_REPLACED) || reasonCodes.includes(SHORT_NAME_V2_REASON_CODES.MODEL_CONTRADICTION)) {
    instructions.push('上一条输出改变了明确的 SKU/型号/颜色/款式事实。重新生成时只使用当前商品数据区中的明确事实，不得用标题中的其它款式替换选中规格。');
  }
  if (reasonCodes.includes(SHORT_NAME_V2_REASON_CODES.FINISH_LENGTH)) {
    instructions.push('上一条输出被截断。重新生成完整的一行 JSON 短名，保留明确型号和关键规格。');
  }
  if (instructions.length === 0) instructions.push('上一条输出未通过格式或安全校验。请只返回符合契约的一行 JSON，不要解释。');
  return instructions.join('\n');
}

export const checkShortNameV2Quality = validateShortNameV2;
export const qualityCheckShortNameV2 = validateShortNameV2;
