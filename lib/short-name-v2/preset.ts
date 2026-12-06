/**
 * The settings-facing short-name rule selector.
 *
 * This is intentionally a small app_settings value rather than a schema
 * change.  A missing value means legacy, so adding the selector cannot alter
 * an existing installation until a user explicitly saves a choice.
 */
export const SHORT_NAME_RULE_PRESET_SETTING = 'short_name_rule_preset' as const;

export const SHORT_NAME_RULE_PRESETS = {
  LEGACY: 'legacy',
  V2_CANDIDATE: 'v2_candidate',
} as const;

export type ShortNameRulePreset = (typeof SHORT_NAME_RULE_PRESETS)[keyof typeof SHORT_NAME_RULE_PRESETS];

export const DEFAULT_SHORT_NAME_RULE_PRESET: ShortNameRulePreset = SHORT_NAME_RULE_PRESETS.LEGACY;

export function isShortNameRulePreset(value: string): value is ShortNameRulePreset {
  return value === SHORT_NAME_RULE_PRESETS.LEGACY || value === SHORT_NAME_RULE_PRESETS.V2_CANDIDATE;
}

/** Unknown or missing settings are fail-closed to the existing behavior. */
export function normalizeShortNameRulePreset(value: string | null | undefined): ShortNameRulePreset {
  return value && isShortNameRulePreset(value) ? value : DEFAULT_SHORT_NAME_RULE_PRESET;
}
