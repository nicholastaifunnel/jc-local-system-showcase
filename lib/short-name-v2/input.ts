import crypto from 'node:crypto';

export type ShortNameInputField = 'name' | 'color' | 'spec' | 'confirmed';
export type ShortNameFactKind =
  | 'category'
  | 'variant'
  | 'model'
  | 'sku'
  | 'fragment'
  | 'quantity'
  | 'dimension'
  | 'year'
  | 'unit'
  | 'packaging'
  | 'condition';

/**
 * Evidence is classified before quality checks.  The class is deliberately
 * separate from `kind`: a quantity can be a real product-content quantity or
 * a supplier procurement quantity, and a dimension can be a hard SKU fact or
 * a secondary physical description.
 */
export type ShortNameEvidenceClass =
  | 'HARD_PRESERVE_FACT'
  | 'OPTIONAL_FACT'
  | 'PROCUREMENT_PACKAGING'
  | 'PRODUCT_CONTENT'
  | 'FRAGMENT';

export interface SourceSpan {
  start: number;
  end: number;
}

export interface ShortNameFact {
  kind: ShortNameFactKind;
  value: string;
  rawValue?: string;
  sourceField: ShortNameInputField;
  sourceSpan?: SourceSpan;
  confidence: 'high' | 'medium';
  selected?: boolean;
  evidenceClass: ShortNameEvidenceClass;
}

export interface ShortNameRawFields {
  rawName?: string | null;
  rawColor?: string | null;
  rawSpec?: string | null;
  /** Product-shaped aliases make this helper safe to use at read boundaries. */
  originalName?: string | null;
  originalColor?: string | null;
  originalSpec?: string | null;
  original_name?: string | null;
  original_color?: string | null;
  original_spec?: string | null;
  confirmedFacts?: Array<Omit<ShortNameFact, 'sourceField' | 'sourceSpan' | 'confidence' | 'evidenceClass'> & Partial<Pick<ShortNameFact, 'sourceSpan' | 'evidenceClass'>>>;
}

export interface ShortNameInputFields {
  name: string;
  color: string;
  spec: string;
}

export type ShortNameInputAmbiguityCode =
  | 'INPUT_EMPTY'
  | 'INPUT_FRAGMENT'
  | 'SALES_UNIT_AMBIGUOUS'
  | 'ROLE_NOT_EVIDENCED'
  | 'CONFLICTING_DIMENSION_EVIDENCE';

export interface ShortNameInputAmbiguity {
  code: ShortNameInputAmbiguityCode;
  message: string;
  sourceField?: ShortNameInputField;
}

export interface ShortNameV2Input {
  raw: ShortNameInputFields;
  cleaned: ShortNameInputFields;
  facts: ShortNameFact[];
  selectedFacts: ShortNameFact[];
  ambiguities: ShortNameInputAmbiguity[];
  inputHash: string;
}

interface FieldValue {
  value: string;
  raw: string;
  rawOffset: number;
  sourceField: ShortNameInputField;
}

const EMPTY_MARKERS = new Set(['', '无', '无规格', '没有', '-', '—', 'N/A', 'n/a', 'NA', 'na']);
const MARKETING_WORDS = /(?:批发|厂家|一件代发|跨境|爆款|网红|包邮)/;
const LABEL_PATTERN = /(名称|颜色|规格(?:型号)?)[：:]/g;
const DIMENSION_PATTERN = /\d+(?:\.\d+)?\s*(?:[*×xX]\s*\d+(?:\.\d+)?\s*)+(?:cm|mm|ml|m)?/gi;
const QUANTITY_PATTERN = /\d+(?:\.\d+)?\s*(?:粒|张|页|本|支|个|件|只|色|盒|套|包|卷|方瓶|外盒|瓶)/giu;
const MODEL_PATTERN = /(?:\b[A-Z]{1,6}[-－]?\d{2,6}\b|\b[A-Z]\d{1,3}\b|\b\d{1,3}#款)/gi;
const YEAR_PATTERN = /\b20\d{2}(?:年)?\b/g;
const CONDITION_PATTERN = /仅空盒|空盒|不含配件|微瑕|单个|整套|随机|盲盒|混发|均发/g;
const UNIT_PATTERN = /\d+(?:\.\d+)?\s*(?:cm|mm|ml|m|CM|MM|ML|M)/gi;
const LABELLED_QUANTITY_PATTERN = /(?:页数|张数|粒数|支数|个数|数量|色数|容量)[：:]?\s*\d+(?:\.\d+)?/g;

function asText(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

/** Only layout cleanup is performed. Raw fields are never rewritten. */
export function cleanShortNameField(value: unknown): string {
  return asText(value)
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

function stripLeadingLabel(value: string): string {
  return value.replace(/^(?:名称|颜色|规格(?:型号)?)[：:]\s*/i, '').trim();
}

function sourceValue(input: ShortNameRawFields, primary: keyof ShortNameRawFields, aliases: Array<keyof ShortNameRawFields>): string {
  const primaryValue = input[primary];
  if (primaryValue != null) return asText(primaryValue);
  for (const alias of aliases) {
    if (input[alias] != null) return asText(input[alias]);
  }
  return '';
}

function parseEmbeddedLabels(field: FieldValue): { values: Record<'name' | 'color' | 'spec', FieldValue[]>; found: boolean } {
  const values: Record<'name' | 'color' | 'spec', FieldValue[]> = { name: [], color: [], spec: [] };
  const matches = [...field.raw.matchAll(LABEL_PATTERN)];
  if (matches.length === 0) return { values, found: false };
  matches.forEach((match, index) => {
    const label = match[1];
    const key = label.startsWith('名') ? 'name' : label.startsWith('颜') ? 'color' : 'spec';
    const start = (match.index ?? 0) + match[0].length;
    const end = matches[index + 1]?.index ?? field.raw.length;
    const rawValue = field.raw.slice(start, end).trim();
    if (rawValue) values[key].push({
      value: cleanShortNameField(rawValue),
      raw: field.raw,
      rawOffset: field.rawOffset + start,
      sourceField: field.sourceField,
    });
  });
  return { values, found: true };
}

function withoutMarketingWords(value: string): string {
  // This intentionally only removes complete, independent marketing tokens.
  // It is not used for facts and must not turn “礼品袋” into “袋”.
  return value
    .split(/(?<=[，,；;\s])/u)
    .map((part) => (MARKETING_WORDS.test(part.trim()) && part.trim().length <= 8 ? '' : part))
    .join('')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function canonicalUnit(value: string): string {
  return value.replace(/(cm|mm|ml)(?![a-z])/gi, (unit) => unit.toUpperCase());
}

function canonicalDimension(value: string): string {
  return canonicalUnit(value).replace(/\s*([*×xX])\s*/g, '*');
}

function uniqueFacts(facts: ShortNameFact[]): ShortNameFact[] {
  const seen = new Set<string>();
  return facts.filter((fact) => {
    const key = `${fact.kind}\u0000${fact.value}\u0000${fact.sourceField}\u0000${fact.selected ? 'selected' : 'title'}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function addMatches(
  facts: ShortNameFact[],
  field: FieldValue,
  pattern: RegExp,
  kind: ShortNameFactKind,
  normalize: (value: string) => string = (value) => value.trim(),
  confidence: 'high' | 'medium' = 'high',
): void {
  pattern.lastIndex = 0;
  for (const match of field.value.matchAll(pattern)) {
    const rawValue = match[0].trim();
    const value = normalize(rawValue);
    if (!value) continue;
    const localStart = match.index ?? 0;
    facts.push({
      kind,
      value,
      rawValue,
      sourceField: field.sourceField,
      sourceSpan: { start: field.rawOffset + localStart, end: field.rawOffset + localStart + rawValue.length },
      confidence,
      selected: field.sourceField === 'color' || field.sourceField === 'spec' || field.sourceField === 'confirmed',
      evidenceClass: 'HARD_PRESERVE_FACT',
    });
  }
}

function addBracketVariants(facts: ShortNameFact[], field: FieldValue): void {
  for (const match of field.value.matchAll(/[【\[]([^】\]]+)[】\]]/g)) {
    const value = cleanShortNameField(match[1]);
    if (!value || EMPTY_MARKERS.has(value)) continue;
    facts.push({
      kind: 'variant',
      value,
      rawValue: match[0],
      sourceField: field.sourceField,
      sourceSpan: { start: field.rawOffset + (match.index ?? 0), end: field.rawOffset + (match.index ?? 0) + match[0].length },
      confidence: 'high',
      selected: field.sourceField !== 'name',
      evidenceClass: 'HARD_PRESERVE_FACT',
    });
  }
}

function makeField(raw: string, sourceField: ShortNameInputField): FieldValue {
  return { raw, value: stripLeadingLabel(cleanShortNameField(raw)), rawOffset: 0, sourceField };
}

function addFactsForField(facts: ShortNameFact[], field: FieldValue): void {
  if (!field.value || EMPTY_MARKERS.has(field.value)) return;
  addBracketVariants(facts, field);
  // A colour/spec field can contain a complete selected variant rather than a
  // literal colour (for example “奶茶熊” or “透明大瓶子”). Keep that complete
  // value as evidence; later classification can downgrade it when it is only
  // procurement language.
  if (field.sourceField === 'color' && field.value.length <= 48 && !isSalesUnitAmbiguous(field.value) && !/[【\[]/u.test(field.value) && !hasUnbalancedMarkup(field.value)) {
    facts.push({
      kind: 'variant',
      value: field.value,
      rawValue: field.value,
      sourceField: field.sourceField,
      sourceSpan: { start: field.rawOffset, end: field.rawOffset + field.value.length },
      confidence: 'high',
      selected: true,
      evidenceClass: 'HARD_PRESERVE_FACT',
    });
  }
  addMatches(facts, field, DIMENSION_PATTERN, 'dimension', canonicalDimension);
  addMatches(facts, field, QUANTITY_PATTERN, 'quantity', canonicalUnit);
  for (const match of field.value.matchAll(LABELLED_QUANTITY_PATTERN)) {
    const label = match[0];
    const number = label.match(/\d+(?:\.\d+)?/)?.[0];
    if (!number) continue;
    const suffix = label.includes('页') ? '页' : label.includes('张') ? '张' : label.includes('粒') ? '粒' : label.includes('支') ? '支' : label.includes('个') ? '个' : label.includes('色') ? '色' : '';
    if (!suffix) continue;
    const localStart = match.index ?? 0;
    facts.push({
      kind: 'quantity',
      value: `${number}${suffix}`,
      rawValue: label,
      sourceField: field.sourceField,
      sourceSpan: { start: field.rawOffset + localStart, end: field.rawOffset + localStart + label.length },
      confidence: 'high',
      selected: field.sourceField !== 'name',
      evidenceClass: 'HARD_PRESERVE_FACT',
    });
  }
  addMatches(facts, field, MODEL_PATTERN, 'model', (value) => value.replace('－', '-').trim());
  addMatches(facts, field, /(?:\d{1,3}#款|[A-Z]款)/gi, 'sku');
  addMatches(facts, field, YEAR_PATTERN, 'year');
  addMatches(facts, field, CONDITION_PATTERN, 'condition');
  addMatches(facts, field, UNIT_PATTERN, 'unit', canonicalUnit);
  // Packaging facts are kept separate from product quantities so the caller
  // can show a sales-unit review without converting a supplier pack to a sale.
  addMatches(facts, field, /\d+(?:\.\d+)?\s*\/\s*(?:盒|展示盒|箱|包|套)/g, 'packaging', (value) => value.replace(/\s+/g, ''));
}

function isProductContentContext(value: string): boolean {
  return /(?:单盒价|盒内|一盒内含|内含|包含|含有)\s*[^\n]{0,80}\d+(?:\.\d+)?\s*(?:张|页|本|支|个|件|只|色|枚|卷)/iu.test(value)
    || /一盒\s*\d+(?:\.\d+)?\s*(?:张|页|本|支|个|件|只|色|枚|卷)\s*[^\n]{0,36}(?:贴纸|胶带|配件|内容|卡片|纸)/iu.test(value);
}

function isProcurementContext(value: string): boolean {
  return /(?:按\s*\d+(?:\.\d+)?\s*倍数拍|拍\s*\d+(?:\.\d+)?\s*(?:个|件|支|本|盒).*?(?:发|整盒|一套)|\d+(?:\.\d+)?\s*(?:个|件|支|本|盒)\s*起批|\d+(?:\.\d+)?\s*(?:盒|箱|支|本)\s*\/\s*(?:箱|展示盒|盒)|批发整盒|采购(?:数量|条件)?)/iu.test(value)
    || (/一盒\s*\d+(?:\.\d+)?\s*(?:个|件|支|本|张|只)/iu.test(value) && !isProductContentContext(value));
}

function isBareFragment(value: string): boolean {
  return /^\s*\d+\s*[*×xX]\s*\d+\s*$/u.test(value)
    || /\d{2,3}\s*\(\s*\d+/u.test(value)
    || /(?:尺寸|规格)\s*[：:]?\s*[【\[][^】\]]*$/u.test(value)
    || /[【\[][^】\]]*$/u.test(value);
}

function addFragmentFact(facts: ShortNameFact[], field: FieldValue): void {
  if (!isBareFragment(field.raw) && !isBareFragment(field.value)) return;
  const value = cleanShortNameField(field.value || field.raw);
  if (!value || EMPTY_MARKERS.has(value)) return;
  facts.push({
    kind: 'fragment',
    value,
    rawValue: field.raw,
    sourceField: field.sourceField,
    sourceSpan: { start: field.rawOffset, end: field.rawOffset + field.raw.length },
    confidence: 'high',
    selected: false,
    evidenceClass: 'FRAGMENT',
  });
}

function rawForFact(fact: ShortNameFact, raw: ShortNameInputFields): string {
  if (fact.sourceField === 'confirmed') return `${raw.name} ${raw.color} ${raw.spec}`;
  return raw[fact.sourceField];
}

function localContextForFact(fact: ShortNameFact, source: string): string {
  const span = fact.sourceSpan;
  if (!span || span.start < 0 || span.end < span.start || span.end > source.length) return source;
  const clauseSeparator = /[，,；;。!?！？\n]/u;
  let start = span.start;
  let end = span.end;
  while (start > 0 && !clauseSeparator.test(source[start - 1] ?? '')) start -= 1;
  while (end < source.length && !clauseSeparator.test(source[end] ?? '')) end += 1;
  return source.slice(start, end).trim();
}

function classifyFact(fact: ShortNameFact, raw: ShortNameInputFields): ShortNameEvidenceClass {
  if (fact.kind === 'fragment') return 'FRAGMENT';
  const source = rawForFact(fact, raw);
  if (isBareFragment(source) && (fact.kind === 'dimension' || fact.kind === 'unit' || fact.kind === 'variant')) return 'FRAGMENT';
  // A procurement sentence can sit beside a real SKU in the same source
  // field.  Classify the quantity/pack token, not every fact in that field.
  if (fact.kind === 'model' || fact.kind === 'sku') return 'HARD_PRESERVE_FACT';
  if (fact.kind === 'packaging') return 'PROCUREMENT_PACKAGING';
  if (fact.kind === 'quantity') {
    const localContext = localContextForFact(fact, source);
    if (isProcurementContext(localContext)) return 'PROCUREMENT_PACKAGING';
    if (isProductContentContext(localContext)) return 'PRODUCT_CONTENT';
  }
  // Standard sheet sizes are the SKU discriminator; a physical dimension
  // next to A4/A5/B5 is usually a secondary description and may be omitted.
  if ((fact.kind === 'dimension' || fact.kind === 'unit') && /\b(?:A[3-6]|B[4-6])\b/iu.test(source)) return 'OPTIONAL_FACT';
  if (fact.kind === 'variant' && /(?:配件|附送|赠品|含(?:有|赠)?)/u.test(fact.value)) return 'OPTIONAL_FACT';
  if (fact.confidence !== 'high') return 'OPTIONAL_FACT';
  return 'HARD_PRESERVE_FACT';
}

function hasUnbalancedMarkup(value: string): boolean {
  const opens = (value.match(/[【\[（(]/g) ?? []).length;
  const closes = (value.match(/[】\]）)]/g) ?? []).length;
  return opens !== closes || /(?:颜色|规格(?:型号)?)[：:]\s*$/.test(value);
}

function isSalesUnitAmbiguous(value: string): boolean {
  return /(?:\d+(?:\.\d+)?\s*\/\s*(?:盒|展示盒|箱|包|套)|按\s*\d+\s*(?:的)?\s*倍数拍|拍\s*\d+\s*(?:个|件|支|本)发(?:整盒|一套)|\d+\s*本一箱|\d+\s*支\/展示盒|\d+\s*(?:个|件|支|本|盒)\s*起批)/i.test(value)
    || (/一盒\s*\d+(?:\.\d+)?\s*(?:个|件|支|本|张|只)/iu.test(value) && !isProductContentContext(value));
}

function isOptionOnly(value: string): boolean {
  return /^(?:\d{2,3}#款|[A-Z]款)$/i.test(value.trim());
}

function stableHash(input: ShortNameInputFields, facts: ShortNameFact[], ambiguities: ShortNameInputAmbiguity[]): string {
  return crypto.createHash('sha256').update(JSON.stringify({ input, facts, ambiguities }), 'utf8').digest('hex');
}

function appendUnique(target: FieldValue[], values: FieldValue[]): void {
  const seen = new Set(target.map((item) => item.value));
  for (const value of values) {
    if (!seen.has(value.value)) {
      target.push(value);
      seen.add(value.value);
    }
  }
}

/**
 * Builds a read-only model input. `raw` is retained for audit/debugging while
 * `cleaned` and the prompt projection are the only values intended for a
 * model request.
 */
export function buildShortNameV2Input(input: ShortNameRawFields): ShortNameV2Input {
  const raw: ShortNameInputFields = {
    name: sourceValue(input, 'rawName', ['originalName', 'original_name']),
    color: sourceValue(input, 'rawColor', ['originalColor', 'original_color']),
    spec: sourceValue(input, 'rawSpec', ['originalSpec', 'original_spec']),
  };

  const fieldValues: Record<'name' | 'color' | 'spec', FieldValue[]> = {
    name: [makeField(raw.name, 'name')],
    color: [makeField(raw.color, 'color')],
    spec: [makeField(raw.spec, 'spec')],
  };
  for (const field of [fieldValues.name[0], fieldValues.color[0], fieldValues.spec[0]]) {
    const parsed = parseEmbeddedLabels(field);
    if (parsed.found) {
      // The original field is retained in `raw`; the prompt-side value is
      // replaced with the labelled values so labels never become model facts.
      field.value = '';
      // An embedded label in a field is authoritative only for the missing
      // target field; an explicitly supplied field is never overwritten.
      for (const key of ['name', 'color', 'spec'] as const) {
        if ((key === field.sourceField || !raw[key]) && parsed.values[key].length > 0) appendUnique(fieldValues[key], parsed.values[key]);
        if (key === 'spec' && parsed.values.spec.length > 0) appendUnique(fieldValues.spec, parsed.values.spec);
      }
    }
  }

  const cleaned: ShortNameInputFields = {
    name: withoutMarketingWords(cleanShortNameField(fieldValues.name.map((item) => item.value).filter(Boolean).join('；'))),
    color: withoutMarketingWords(cleanShortNameField(fieldValues.color.map((item) => item.value).filter(Boolean).join('；'))),
    spec: withoutMarketingWords(cleanShortNameField(fieldValues.spec.map((item) => item.value).filter(Boolean).join('；'))),
  };

  const facts: ShortNameFact[] = [];
  for (const key of ['name', 'color', 'spec'] as const) {
    for (const field of fieldValues[key]) {
      addFactsForField(facts, field);
      addFragmentFact(facts, field);
    }
  }
  for (const fact of input.confirmedFacts ?? []) {
    const value = cleanShortNameField(fact.value);
    if (!value) continue;
    facts.push({
      ...fact,
      value,
      sourceField: 'confirmed',
      confidence: 'high',
      selected: true,
      evidenceClass: fact.evidenceClass ?? 'HARD_PRESERVE_FACT',
    });
  }

  const ambiguities: ShortNameInputAmbiguity[] = [];
  if (!cleaned.name && !cleaned.color && !cleaned.spec) {
    ambiguities.push({ code: 'INPUT_EMPTY', message: '名称、颜色、规格均为空' });
  }
  for (const key of ['name', 'color', 'spec'] as const) {
    if (hasUnbalancedMarkup(raw[key]) || isBareFragment(raw[key])) ambiguities.push({ code: 'INPUT_FRAGMENT', message: `${key}字段可能是断片或未闭合标签`, sourceField: key });
    if (isSalesUnitAmbiguous(raw[key])) ambiguities.push({ code: 'SALES_UNIT_AMBIGUOUS', message: '供货包装或采购倍数不能直接推断直播销售单位', sourceField: key });
    if ((key === 'color' || key === 'spec') && isOptionOnly(cleanShortNameField(raw[key]))) {
      ambiguities.push({ code: 'ROLE_NOT_EVIDENCED', message: '仅有款号，无法从文字证据还原角色或图案', sourceField: key });
    }
  }
  // A dimension from the selected field and a different range in the title
  // are not silently reconciled. This covers malformed source specs such as
  // “10*1m” beside a title range “2-30mm”.
  if (/(?:\d+\s*[-~～]\s*\d+\s*mm)/i.test(raw.name) && /\d+(?:\.\d+)?\s*[*×xX]\s*\d+(?:\.\d+)?\s*m\b/i.test(`${raw.color} ${raw.spec}`)) {
    ambiguities.push({ code: 'CONFLICTING_DIMENSION_EVIDENCE', message: '标题范围与选中规格的尺寸/单位冲突' });
  }

  const dedupedFacts = uniqueFacts(facts).map((fact) => fact.sourceField === 'confirmed'
    ? fact
    : {
      ...fact,
      evidenceClass: classifyFact(fact, raw),
    });
  // A model/SKU which appears only in the title is still a hard fact when no
  // selected field supplies a competing model.  If a selected SKU exists,
  // title-only models remain context and are checked as contradictions when a
  // candidate uses them.
  const hasSelectedModel = dedupedFacts.some((fact) =>
    fact.selected && fact.evidenceClass === 'HARD_PRESERVE_FACT' && (fact.kind === 'model' || fact.kind === 'sku'),
  );
  if (!hasSelectedModel) {
    for (const fact of dedupedFacts) {
      if (fact.sourceField === 'name' && (fact.kind === 'model' || fact.kind === 'sku') && fact.evidenceClass === 'HARD_PRESERVE_FACT') {
        fact.selected = true;
      }
    }
  }
  const selectedFacts = dedupedFacts.filter((fact) => fact.selected && fact.evidenceClass === 'HARD_PRESERVE_FACT');
  return {
    raw,
    cleaned,
    facts: dedupedFacts,
    selectedFacts,
    ambiguities: ambiguities.filter((item, index, all) => all.findIndex((other) => other.code === item.code && other.sourceField === item.sourceField) === index),
    inputHash: stableHash(cleaned, dedupedFacts, ambiguities),
  };
}

export const prepareShortNameInput = buildShortNameV2Input;
export const createShortNameV2Input = buildShortNameV2Input;

/**
 * Projection sent to an LLM. It intentionally excludes product IDs, current
 * short names, and the raw value copy retained by the audit layer.
 */
export function toShortNameV2PromptInput(input: ShortNameV2Input): string {
  return JSON.stringify({
    name: input.cleaned.name,
    color: input.cleaned.color,
    spec: input.cleaned.spec,
    confirmedFacts: input.facts.filter((fact) => fact.sourceField === 'confirmed'),
    evidence: input.facts.filter((fact) => fact.sourceField !== 'confirmed').map(({ kind, value, sourceField, confidence, selected, evidenceClass }) => ({ kind, value, sourceField, confidence, selected, evidenceClass })),
    evidencePolicy: {
      hardPreserve: input.facts.filter((fact) => fact.evidenceClass === 'HARD_PRESERVE_FACT').map((fact) => fact.value),
      optional: input.facts.filter((fact) => fact.evidenceClass === 'OPTIONAL_FACT').map((fact) => fact.value),
      procurementPackaging: input.facts.filter((fact) => fact.evidenceClass === 'PROCUREMENT_PACKAGING').map((fact) => fact.value),
      productContent: input.facts.filter((fact) => fact.evidenceClass === 'PRODUCT_CONTENT').map((fact) => fact.value),
      fragments: input.facts.filter((fact) => fact.evidenceClass === 'FRAGMENT').map((fact) => fact.value),
    },
    ambiguities: input.ambiguities.map(({ code, message }) => ({ code, message })),
  });
}

export function buildShortNameV2UserPrompt(input: ShortNameV2Input): string {
  return `【当前商品数据区】\n${toShortNameV2PromptInput(input)}\n【当前商品数据区结束】`;
}
