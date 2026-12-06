import { describe, expect, it } from 'vitest';
import { buildShortNameV2Input } from '@/lib/short-name-v2/input';
import {
  buildV2CorrectionInstruction,
  classifyV2QualityDisposition,
  validateShortNameV2,
} from '@/lib/short-name-v2/quality';
import { SHORT_NAME_V2_REASON_CODES as REASONS } from '@/lib/short-name-v2/rules';

function quality(shortName: string, input: ReturnType<typeof buildShortNameV2Input>, finishReason?: string) {
  return validateShortNameV2(JSON.stringify({ shortName }), input, { finishReason });
}

describe('short-name V2.1 hybrid quality policy', () => {
  it('classifies evidence without treating optional dimensions or product content as procurement', () => {
    const input = buildShortNameV2Input({
      rawName: 'A4双面磁性白板',
      rawColor: '含笔擦配件',
      rawSpec: 'A4 21*30CM',
    });
    expect(input.facts.some((fact) => fact.evidenceClass === 'HARD_PRESERVE_FACT' && fact.value === 'A4')).toBe(true);
    expect(input.facts.some((fact) => fact.evidenceClass === 'OPTIONAL_FACT' && fact.value === '21*30CM')).toBe(true);
    expect(input.facts.some((fact) => fact.evidenceClass === 'OPTIONAL_FACT' && fact.value.includes('配件'))).toBe(true);

    const content = buildShortNameV2Input({ rawName: '贴纸胶带礼盒', rawColor: '', rawSpec: '单盒价，一盒4张贴纸+4张胶带' });
    expect(content.facts.some((fact) => fact.evidenceClass === 'PRODUCT_CONTENT' && fact.value === '4张')).toBe(true);
    expect(quality('贴纸胶带礼盒-4张贴纸+4张胶带', content).status).toBe('PASS');
  });

  it('returns PASS, corrective retry, warning accept, and final fail', () => {
    const passInput = buildShortNameV2Input({ rawName: 'A5线圈本', rawColor: '奶茶熊', rawSpec: '70张' });
    expect(classifyV2QualityDisposition(quality('A5线圈本-奶茶熊-70张', passInput), { attemptCount: 1 })).toBe('PASS');

    const missingSkuInput = buildShortNameV2Input({ rawName: '', rawColor: '', rawSpec: 'H2034-表情包猜成语' });
    const missingSku = quality('表情包猜成语', missingSkuInput);
    expect(classifyV2QualityDisposition(missingSku, { attemptCount: 1 })).toBe('CORRECTIVE_RETRY');
    expect(classifyV2QualityDisposition(missingSku, { attemptCount: 2 })).toBe('WARNING_ACCEPT');
    expect(missingSku.status).toBe('FAIL');
    expect(classifyV2QualityDisposition(missingSku, { attemptCount: 1, maxAttempts: 1 })).toBe('FINAL_FAIL');

    const warningInput = buildShortNameV2Input({ rawName: '星空夜光弹力球', rawColor: '', rawSpec: '一盒20个；按20倍数拍' });
    const warning = quality('星空夜光弹力球', warningInput);
    expect(classifyV2QualityDisposition(warning, { attemptCount: 1 })).toBe('WARNING_ACCEPT');
    const outputViolation = quality('星空夜光弹力球-20个装', warningInput);
    expect(classifyV2QualityDisposition(outputViolation, { attemptCount: 1 })).toBe('CORRECTIVE_RETRY');

    const unsafe = quality('星空夜光弹力球|20个', warningInput);
    expect(classifyV2QualityDisposition(unsafe, { attemptCount: 1 })).toBe('FINAL_FAIL');

    const truncated = validateShortNameV2('{"shortName":"星空夜光', warningInput, { finishReason: 'length' });
    expect(classifyV2QualityDisposition(truncated, { attemptCount: 1 })).toBe('CORRECTIVE_RETRY');
    expect(classifyV2QualityDisposition(truncated, { attemptCount: 2 })).toBe('FINAL_FAIL');
  });

  it('detects fragments only when the output uses them and builds issue-specific corrections', () => {
    const input = buildShortNameV2Input({ rawName: '礼品袋-涂鸦', rawColor: '', rawSpec: '30*2' });
    const safe = quality('礼品袋-涂鸦', input);
    expect(input.facts.some((fact) => fact.evidenceClass === 'FRAGMENT')).toBe(true);
    expect(classifyV2QualityDisposition(safe, { attemptCount: 1 })).toBe('WARNING_ACCEPT');

    const used = quality('礼品袋-30*2', input);
    expect(classifyV2QualityDisposition(used, { attemptCount: 1 })).toBe('CORRECTIVE_RETRY');
    const correction = buildV2CorrectionInstruction(used, input);
    expect(correction).toContain('不要使用残缺片段');
    expect(correction).toContain('30*2');
  });

  it('warning-accepts an unknown role code until the output actually invents a role', () => {
    const input = buildShortNameV2Input({ rawName: '卡通挂件', rawColor: '', rawSpec: '30#款' });
    const safe = quality('卡通挂件-30#款', input);
    expect(classifyV2QualityDisposition(safe, { attemptCount: 1 })).toBe('WARNING_ACCEPT');

    const invented = quality('卡通挂件-咖啡猫-30#款', input);
    expect(classifyV2QualityDisposition(invented, { attemptCount: 1 })).toBe('CORRECTIVE_RETRY');
    expect(buildV2CorrectionInstruction(invented, input)).toContain('不得猜角色');
  });

  it('keeps a selected SKU hard when procurement text shares the same field', () => {
    const input = buildShortNameV2Input({
      rawName: '表情包猜成语',
      rawColor: '',
      rawSpec: 'H2034；24个起批',
    });
    expect(input.selectedFacts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'model', value: 'H2034', evidenceClass: 'HARD_PRESERVE_FACT' }),
    ]));
    const missingSku = quality('表情包猜成语', input);
    expect(classifyV2QualityDisposition(missingSku, { attemptCount: 1 })).toBe('CORRECTIVE_RETRY');
  });

  it('separates product contents from procurement quantities inside one source field', () => {
    const input = buildShortNameV2Input({
      rawName: '贴纸胶带礼盒',
      rawColor: '',
      rawSpec: '单盒价，一盒4张贴纸+4张胶带；20个起批',
    });
    expect(input.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'quantity', value: '4张', evidenceClass: 'PRODUCT_CONTENT' }),
      expect.objectContaining({ kind: 'quantity', value: '20个', evidenceClass: 'PROCUREMENT_PACKAGING' }),
    ]));

    const safeContent = quality('贴纸胶带礼盒-4张贴纸+4张胶带', input);
    expect(classifyV2QualityDisposition(safeContent, { attemptCount: 1 })).toBe('WARNING_ACCEPT');

    const promotedProcurement = quality('贴纸胶带礼盒-20个装', input);
    expect(classifyV2QualityDisposition(promotedProcurement, { attemptCount: 1 })).toBe('CORRECTIVE_RETRY');
    expect(classifyV2QualityDisposition(promotedProcurement, { attemptCount: 2 })).toBe('WARNING_ACCEPT');
  });

  it.each([
    REASONS.FACT_REPLACED, REASONS.MISSING_EXPLICIT_FACT, REASONS.MODEL_CONTRADICTION,
    REASONS.OUTPUT_SALES_UNIT_VIOLATION, REASONS.OUTPUT_ROLE_NOT_EVIDENCED,
    REASONS.FRAGMENT_USED, REASONS.UNIT_CHANGED, REASONS.INVENTED_RANDOM,
  ])('retries %s once and retains the second name with its quality warning', (reason) => {
    const result = {
      status: 'FAIL' as const, shortName: '可人工修改的短名',
      reasonCodes: [reason, REASONS.INPUT_INCOMPLETE], missingFacts: [],
    };
    expect(classifyV2QualityDisposition(result, { attemptCount: 1 })).toBe('CORRECTIVE_RETRY');
    expect(classifyV2QualityDisposition(result, { attemptCount: 2 })).toBe('WARNING_ACCEPT');
    expect(result.status).toBe('FAIL');
    expect(result.reasonCodes).toContain(reason);
  });

  it.each([
    '', '{"shortName":""}', '{"shortName":', '{"shortName":42}',
    '{"shortName":"名称","extra":1}', '{"short_name":"名称"}',
    '{\n"shortName":"名称"}', '```json\n{"shortName":"名称"}\n```',
    '{"shortName":"分析：这是名称"}', '{"shortName":"名称|红色"}',
    '{"shortName":"名称--红色"}', JSON.stringify({ shortName: '长'.repeat(81) }),
  ])('does not warning-accept unusable final output: %s', (raw) => {
    const input = buildShortNameV2Input({ rawName: '商品', rawSpec: 'H2034' });
    const result = validateShortNameV2(raw, input);
    expect(classifyV2QualityDisposition(result, { attemptCount: 2 })).toBe('FINAL_FAIL');
  });

  it('keeps unknown signals and length-truncated valid JSON blocked at the second attempt', () => {
    const input = buildShortNameV2Input({ rawName: '商品', rawSpec: 'H2034' });
    const result = quality('商品', input);
    result.reasonCodes.push('unknown_quality_signal' as typeof REASONS.FACT_REPLACED);
    expect(classifyV2QualityDisposition(result, { attemptCount: 2 })).toBe('FINAL_FAIL');
    expect(classifyV2QualityDisposition(quality('商品', input, 'length'), { attemptCount: 2 })).toBe('FINAL_FAIL');
  });

  it('keeps caller-confirmed evidence authoritative over raw supplier context', () => {
    const input = buildShortNameV2Input({
      rawName: '测试商品',
      rawColor: '',
      rawSpec: '20个起批',
      confirmedFacts: [
        { kind: 'quantity', value: '1个' },
        { kind: 'quantity', value: '2张', evidenceClass: 'PRODUCT_CONTENT' },
      ],
    });
    expect(input.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceField: 'confirmed', value: '1个', evidenceClass: 'HARD_PRESERVE_FACT' }),
      expect.objectContaining({ sourceField: 'confirmed', value: '2张', evidenceClass: 'PRODUCT_CONTENT' }),
    ]));
    expect(input.selectedFacts).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceField: 'confirmed', value: '1个', evidenceClass: 'HARD_PRESERVE_FACT' }),
    ]));

    const omittedConfirmedFact = quality('测试商品', input);
    expect(classifyV2QualityDisposition(omittedConfirmedFact, { attemptCount: 1 })).toBe('CORRECTIVE_RETRY');
  });
});
