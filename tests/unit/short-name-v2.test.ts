import { describe, expect, it } from 'vitest';
import {
  buildShortNameV2Input,
  buildShortNameV2UserPrompt,
  toShortNameV2PromptInput,
} from '@/lib/short-name-v2/input';
import {
  SHORT_NAME_V2_CONTRACT_VERSION,
  SHORT_NAME_V2_PROMPT,
  SHORT_NAME_V2_RULE_METADATA,
  SHORT_NAME_V2_RULE_VERSION,
} from '@/lib/short-name-v2/rules';
import {
  parseShortNameV2Candidate,
  validateShortNameV2,
} from '@/lib/short-name-v2/quality';

describe('short-name V2 candidate metadata and input projection', () => {
  it('has one stable contract, no placeholder, and a prompt hash', () => {
    expect(SHORT_NAME_V2_RULE_VERSION).toContain('v2');
    expect(SHORT_NAME_V2_CONTRACT_VERSION).toBe('short-name-json-v1');
    expect(SHORT_NAME_V2_PROMPT).not.toContain('{{');
    expect(SHORT_NAME_V2_PROMPT).not.toContain('不要JSON');
    expect(SHORT_NAME_V2_PROMPT).toContain('唯一字段shortName');
    expect(SHORT_NAME_V2_RULE_METADATA.promptSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(SHORT_NAME_V2_RULE_METADATA.prompt).toBe(SHORT_NAME_V2_PROMPT);
  });

  it('keeps raw fields while cleaning only the model-side copy and splitting labels', () => {
    const input = buildShortNameV2Input({
      rawName: ' 15格收纳盒  批发 ',
      rawColor: '透明色',
      rawSpec: '颜色:透明色规格:大15格【27.5*16.3*5.5cm】',
    });
    expect(input.raw.spec).toBe('颜色:透明色规格:大15格【27.5*16.3*5.5cm】');
    expect(input.cleaned.color).toBe('透明色');
    expect(input.cleaned.spec).toContain('大15格');
    expect(input.cleaned.spec).not.toContain('规格:');
    expect(input.cleaned.spec).not.toContain('颜色:');
    expect(input.facts.some((fact) => fact.kind === 'dimension' && fact.value.includes('CM'))).toBe(true);
    const prompt = toShortNameV2PromptInput(input);
    expect(prompt).not.toContain('15格收纳盒  批发');
    expect(prompt).toContain('15格收纳盒');
    expect(buildShortNameV2UserPrompt(input)).toContain('当前商品数据区');
  });
});

describe('short-name V2 strict output gate', () => {
  it('accepts only one-line JSON with the one shortName key', () => {
    expect(parseShortNameV2Candidate('{"shortName":"A5线圈本-奶茶熊-70张"}').status).toBe('PASS');
    expect(parseShortNameV2Candidate('A5线圈本-奶茶熊-70张').reasonCodes).toContain('SHORT_NAME_INVALID_JSON');
    expect(parseShortNameV2Candidate('{"shortName":"贴纸","analysis":"x"}').reasonCodes).toContain('SHORT_NAME_JSON_EXTRA_KEYS');
    expect(parseShortNameV2Candidate('{"short_name":"贴纸"}').reasonCodes).toContain('SHORT_NAME_JSON_EXTRA_KEYS');
    expect(parseShortNameV2Candidate('{"shortName":"贴纸"}\n').reasonCodes).toEqual([]);
    expect(parseShortNameV2Candidate('{"shortName":"贴纸|红"}').reasonCodes).toContain('SHORT_NAME_UNSAFE_SEPARATOR');
    expect(parseShortNameV2Candidate('{"shortName":"说明如下"}').reasonCodes).toContain('SHORT_NAME_MARKDOWN_OR_ANALYSIS');
    expect(parseShortNameV2Candidate('{"shortName":""}').reasonCodes).toContain('SHORT_NAME_EMPTY_CANDIDATE');
    expect(parseShortNameV2Candidate(`{"shortName":"${'很长'.repeat(50)}"}`).reasonCodes).toContain('SHORT_NAME_UNSAFE_LENGTH');
  });

  it('rejects a model response truncated by finish_reason=length', () => {
    const input = buildShortNameV2Input({ rawName: 'A5线圈本', rawColor: '奶茶熊', rawSpec: '70张' });
    const result = validateShortNameV2('{"shortName":"A5线圈本-奶茶熊-70张"}', input, { finishReason: 'length' });
    expect(result.status).toBe('FAIL');
    expect(result.reasonCodes).toContain('SHORT_NAME_FINISH_LENGTH');
  });
});

describe('short-name V2 evidence-aware validation', () => {
  it('gives selected SKU facts priority over generic title facts', () => {
    const input = buildShortNameV2Input({
      rawName: '2.6mm拼豆每格330粒120色补充装',
      rawColor: '黑豆H7 (2.6mm拼豆1000粒补充装)',
      rawSpec: '',
    });
    expect(validateShortNameV2('{"shortName":"拼豆补充包-2.6MM-黑色H7-1000粒"}', input).status).toBe('PASS');
    const wrong = validateShortNameV2('{"shortName":"拼豆补充包-2.6MM-黑色H7-330粒"}', input);
    expect(wrong.status).toBe('FAIL');
    expect(wrong.reasonCodes).toContain('SHORT_NAME_EXPLICIT_FACT_REPLACED');
  });

  it('rejects a different selected model and a title-only product variant', () => {
    const sword = buildShortNameV2Input({ rawName: 'TS039方块异界弹射抛壳弓箭', rawColor: '', rawSpec: '规格:TS038 方块异界弹射抛壳圣剑' });
    expect(validateShortNameV2('{"shortName":"方块异界弹射抛壳圣剑-TS038"}', sword).status).toBe('PASS');
    expect(validateShortNameV2('{"shortName":"方块异界弹射抛壳弓箭-TS039"}', sword).status).toBe('FAIL');

    const bottle = buildShortNameV2Input({ rawName: '拼豆104钉画线板及配件', rawColor: '透明大瓶子【450ml】', rawSpec: '' });
    expect(validateShortNameV2('{"shortName":"拼豆收纳瓶-透明-450ML"}', bottle).status).toBe('PASS');
    expect(validateShortNameV2('{"shortName":"拼豆104钉画线板"}', bottle).status).toBe('FAIL');
  });

  it('preserves numeric model, year, unit and condition evidence', () => {
    const input = buildShortNameV2Input({
      rawName: '2027年B6彩页年历本',
      rawColor: 'B6年历星三宫格【96张/本】',
      rawSpec: '微瑕',
    });
    expect(validateShortNameV2('{"shortName":"2027年B6彩页年历本-星三宫格-96张/本-微瑕"}', input).status).toBe('PASS');
    expect(validateShortNameV2('{"shortName":"2026年B6彩页年历本-星三宫格-96页"}', input).status).toBe('FAIL');
  });

  it('does not invent roles from an option code and reports sales-unit ambiguity', () => {
    const coded = buildShortNameV2Input({ rawName: '怪叫锤钥匙扣', rawColor: '011#款', rawSpec: '' });
    const safeCode = validateShortNameV2('{"shortName":"怪叫锤钥匙扣-011#款"}', coded);
    expect(safeCode.status).toBe('REVIEW');
    expect(safeCode.reasonCodes).toContain('SHORT_NAME_ROLE_NOT_EVIDENCED');
    const invented = validateShortNameV2('{"shortName":"怪叫锤钥匙扣-咖啡猫"}', coded);
    expect(invented.status).toBe('FAIL');

    const packaging = buildShortNameV2Input({ rawName: '马里奥公仔盲盒', rawColor: 'KXL-115', rawSpec: '一大盒12个/按12的倍数拍' });
    const review = validateShortNameV2('{"shortName":"马里奥公仔盲盒-KXL-115-12个装"}', packaging);
    expect(review.status).toBe('REVIEW');
    expect(review.reasonCodes).toContain('SHORT_NAME_SALES_UNIT_REVIEW');
  });

  it('flags incomplete source, does not add an absent dimension unit, and catches trusted variant collisions', () => {
    const fragment = buildShortNameV2Input({ rawName: '拼豆融合豆材料包', rawColor: '【拼豆', rawSpec: '' });
    expect(validateShortNameV2('{"shortName":"拼豆材料包"}', fragment).status).toBe('REVIEW');

    const noUnit = buildShortNameV2Input({ rawName: '卡皮巴拉戳戳乐空盒', rawColor: '', rawSpec: 'B款【仅空盒】;17.3*25.3' });
    const unitAdded = validateShortNameV2('{"shortName":"卡皮巴拉戳戳乐空盒-B款-17.3*25.3CM"}', noUnit);
    expect(unitAdded.status).toBe('FAIL');
    expect(unitAdded.reasonCodes).toContain('SHORT_NAME_UNIT_CHANGED');

    const first = buildShortNameV2Input({ rawName: '简约兔兔便签本', rawColor: '闭眼', rawSpec: '50页' });
    const second = buildShortNameV2Input({ rawName: '简约兔兔便签本', rawColor: '音乐', rawSpec: '50页' });
    const collision = validateShortNameV2('{"shortName":"简约兔兔便签本-50页"}', second, {
      sourceGroupKey: 'rabbit-note',
      peers: [{ sourceGroupKey: 'rabbit-note', inputHash: first.inputHash, shortName: '简约兔兔便签本-50页' }],
    });
    expect(collision.status).toBe('REVIEW');
    expect(collision.reasonCodes).toContain('SHORT_NAME_POSSIBLE_VARIANT_COLLISION');
  });
});
