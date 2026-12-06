'use client';

import { useCallback, useEffect, useState } from 'react';
import { PageHeader, Card, Btn, Input, Loading, Select } from '@/components/ui';
import { getActionErrorMessage } from '@/lib/action-feedback';
import { useToast } from '@/components/ToastProvider';

interface Settings {
  exchange_rate: string;
  deepseek_model: string;
  deepseek_api_key_configured: boolean;
  deepseek_api_key_masked: string;
  deepseek_prompt: string;
  short_name_rule_preset: string;
  pdf_date_basis: string;
  image_retention_months: string;
  default_product_code: string;
  last_db_backup_at: string;
  last_image_cleanup_at: string;
  last_image_cleanup_count: string;
  short_name_v2_candidate: ShortNameV2Candidate;
}

interface ShortNameV2Candidate {
  label: string;
  ruleVersion: string;
  promptVersion: string;
  contractVersion: string;
  promptSha256: string;
  maxLength: number;
  preset: string;
  defaultPreset: string;
  productionStatus: string;
  keyChanges: string[];
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [deepseekApiKeyDraft, setDeepseekApiKeyDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [maintMsg, setMaintMsg] = useState('');
  const [maintAction, setMaintAction] = useState<'backup' | 'full-backup' | 'cleanup-images' | 'integrity' | null>(null);
  const [rulePresetDraft, setRulePresetDraft] = useState(false);
  const [v2PreviewStatus, setV2PreviewStatus] = useState<string | null>(null);
  const toast = useToast();

  const load = useCallback(() => {
    setLoading(true);
    fetch('/api/settings')
      .then((r) => r.json())
      .then((d) => {
        setSettings(d.settings);
        setDeepseekApiKeyDraft('');
        setRulePresetDraft(false);
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const update = (key: Exclude<keyof Settings, 'short_name_v2_candidate'>, value: string) => {
    if (!settings) return;
    setSettings({ ...settings, [key]: value });
  };

  const selectRulePreset = (value: string) => {
    update('short_name_rule_preset', value);
    setRulePresetDraft(true);
  };

  const loadV2Preview = async () => {
    try {
      const res = await fetch('/api/short-names/v2/preview');
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || '预览读取失败');
      setV2PreviewStatus(`只读计划已加载：${data.items?.length ?? 0} 条商品 / ${data.plannedRequestCount ?? 0} 个请求；API 0，正式库写入 0`);
    } catch (err) {
      setV2PreviewStatus(getActionErrorMessage(err, 'V2 预览读取失败'));
    }
  };

  const save = async () => {
    if (!settings || saving) return;
    setSaving(true);
    try {
      const payload: Record<string, string> = {
        exchange_rate: settings.exchange_rate,
        deepseek_model: settings.deepseek_model,
        deepseek_prompt: settings.deepseek_prompt,
        pdf_date_basis: settings.pdf_date_basis,
        image_retention_months: settings.image_retention_months,
        default_product_code: settings.default_product_code,
      };
      // Do not write a default/backfilled preset.  The selector becomes part
      // of the PATCH only after the user explicitly changes it.
      if (rulePresetDraft) payload.short_name_rule_preset = settings.short_name_rule_preset;
      if (deepseekApiKeyDraft.trim() && !deepseekApiKeyDraft.includes('*')) {
        payload.deepseek_api_key = deepseekApiKeyDraft;
      }
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.error) {
        toast.error(getActionErrorMessage(data.error, '设置保存失败'));
        return;
      }
      if (data.settings) {
        setSettings(data.settings);
        setDeepseekApiKeyDraft('');
      }
      setRulePresetDraft(false);
      toast.success('设置已保存');
    } catch (err) {
      toast.error(getActionErrorMessage(err, '设置保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const testDeepSeek = async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/settings/test-deepseek', { method: 'POST' });
      const data = await res.json();
      if (data.error) {
        const msg = getActionErrorMessage(data.error, 'DeepSeek 连接失败');
        setTestResult(`失败: ${msg}`);
        toast.error(msg, '连接失败');
      } else {
        setTestResult(`成功: ${data.shortName}`);
        toast.success(`连接成功：${data.shortName}`);
      }
    } catch (err) {
      const msg = getActionErrorMessage(err, 'DeepSeek 连接失败');
      setTestResult(`失败: ${msg}`);
      toast.error(msg, '连接失败');
    } finally {
      setTesting(false);
    }
  };

  const runMaintenance = async (action: 'backup' | 'full-backup' | 'cleanup-images' | 'integrity') => {
    if (maintAction) return;
    setMaintAction(action);
    setMaintMsg('');
    try {
      const res = await fetch(`/api/maintenance/${action}`, { method: action === 'integrity' ? 'GET' : 'POST' });
      const data = await res.json();
      if (data.error) {
        const msg = getActionErrorMessage(data.error, '维护操作失败');
        setMaintMsg(msg);
        toast.error(msg);
        return;
      }
      let msg = '';
      if (action === 'backup') msg = `备份完成: ${data.path}`;
      else if (action === 'full-backup') msg = `完整备份完成: ${data.path}`;
      else if (action === 'cleanup-images') msg = `清理完成: 删除 ${data.deleted} 张图片`;
      else msg = data.ok ? '数据库完整性检查通过' : `检查失败: ${data.message}`;
      setMaintMsg(msg);
      if (action === 'integrity' && !data.ok) toast.error(msg);
      else toast.success(msg);
      load();
    } catch (err) {
      const msg = getActionErrorMessage(err, '维护操作失败');
      setMaintMsg(msg);
      toast.error(msg);
    } finally {
      setMaintAction(null);
    }
  };

  if (loading || !settings) return <Loading />;

  return (
    <div className="jc-page">
      <PageHeader
        title="设置"
        subtitle="系统参数与维护"
        action={
          <Btn onClick={() => void save()} loading={saving} loadingText="保存中…" data-testid="settings-save">
            保存设置
          </Btn>
        }
      />

      <div className="space-y-4">
        <Card>
          <h2 className="mb-3 jc-section-title">汇率与编号</h2>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-[var(--text-muted)]">汇率 (RMB → MYR)</label>
              <Input value={settings.exchange_rate} onChange={(v) => update('exchange_rate', v)} />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--text-muted)]">默认商品编号</label>
              <Input value={settings.default_product_code} onChange={(v) => update('default_product_code', v)} />
            </div>
          </div>
        </Card>

        <Card>
          <h2 className="mb-3 jc-section-title">DeepSeek 短名生成</h2>
          <div className="grid gap-3">
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-[var(--text-muted)]">API Key</label>
                <Input
                  type="password"
                  value={deepseekApiKeyDraft}
                  onChange={setDeepseekApiKeyDraft}
                  placeholder={settings.deepseek_api_key_configured
                    ? `${settings.deepseek_api_key_masked}（已配置；留空不修改）`
                    : '输入 API Key'}
                />
                {settings.deepseek_api_key_configured && (
                  <div className="mt-1 text-xs text-[var(--text-muted)]">已配置；留空不修改</div>
                )}
              </div>
              <div>
                <label className="mb-1 block text-xs text-[var(--text-muted)]">模型</label>
                <Input value={settings.deepseek_model} onChange={(v) => update('deepseek_model', v)} />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--text-muted)]">系统提示词</label>
              <textarea
                value={settings.deepseek_prompt}
                onChange={(e) => update('deepseek_prompt', e.target.value)}
                rows={6}
                className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-3">
              <Btn
                variant="secondary"
                onClick={() => void testDeepSeek()}
                loading={testing}
                loadingText="测试中…"
                data-testid="settings-test-deepseek"
              >
                测试连接
              </Btn>
              {testResult && <span className="text-sm text-[var(--text-secondary)]">{testResult}</span>}
            </div>
          </div>
        </Card>

        <Card>
          <h2 className="mb-3 jc-section-title">直播短名 V2（候选）</h2>
          <div className="grid gap-3" data-testid="short-name-v2-candidate">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-medium text-[var(--text-primary)]">规则预设</div>
                <div className="mt-1 text-xs text-[var(--text-muted)]">
                  只影响以后新建的短名批次；不会重生成或修改现有商品名称。
                </div>
              </div>
              <Select
                value={settings.short_name_rule_preset}
                onChange={selectRulePreset}
                className="min-w-52"
                aria-label="短名规则预设"
                options={[
                  { value: 'legacy', label: 'legacy（当前有效配置）' },
                  { value: 'v2_candidate', label: 'JC 直播短名 V2（候选）' },
                ]}
              />
            </div>
            <div className="grid gap-1 text-xs text-[var(--text-secondary)] md:grid-cols-2">
              <span>候选规则版本：{settings.short_name_v2_candidate.ruleVersion}</span>
              <span>Prompt 版本：{settings.short_name_v2_candidate.promptVersion}</span>
              <span>Prompt SHA-256：{settings.short_name_v2_candidate.promptSha256}</span>
              <span>输出契约：{settings.short_name_v2_candidate.contractVersion}</span>
              <span>当前模型：{settings.deepseek_model || 'deepseek-chat'}</span>
              <span>安全上限：{settings.short_name_v2_candidate.maxLength} 字符</span>
            </div>
            <div className="text-xs text-amber-200">
              {rulePresetDraft
                ? '尚未保存：生产规则仍未启用。点击“保存设置”后才会记录选择，不会触发生成。'
                : settings.short_name_rule_preset === 'v2_candidate'
                  ? '已明确保存候选预设：仅以后新建批次可使用；生产规则仍需后续评估批准。'
                  : '生产规则未启用；当前仍使用 legacy。'}
            </div>
            <div>
              <div className="mb-1 text-xs font-medium text-[var(--text-secondary)]">关键变化</div>
              <ul className="list-disc space-y-1 pl-5 text-xs text-[var(--text-muted)]">
                {settings.short_name_v2_candidate.keyChanges.map((change) => <li key={change}>{change}</li>)}
              </ul>
            </div>
            {rulePresetDraft && (
              <div className="text-xs text-[var(--info)]">
                已选择新预设；点击右上角“保存设置”后才会写入。当前页面尚未保存。
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Btn variant="secondary" onClick={() => void loadV2Preview()} data-testid="short-name-v2-preview">
                加载固定20条只读预览
              </Btn>
              {v2PreviewStatus && <span className="text-xs text-[var(--text-secondary)]">{v2PreviewStatus}</span>}
            </div>
          </div>
        </Card>

        <Card>
          <h2 className="mb-3 jc-section-title">PDF 与图片</h2>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-[var(--text-muted)]">PDF 日期依据</label>
              <Select
                value={settings.pdf_date_basis}
                onChange={(v) => update('pdf_date_basis', v)}
                className="w-full"
                aria-label="PDF 日期依据"
                options={[
                  { value: 'ordered_at', label: '下单日期' },
                  { value: 'shipped_at', label: '发货日期' },
                  { value: 'imported_at', label: '导入日期' },
                ]}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--text-muted)]">图片保留月数</label>
              <Select
                value={settings.image_retention_months}
                onChange={(v) => update('image_retention_months', v)}
                className="w-full"
                aria-label="图片保留月数"
                options={[
                  { value: '1', label: '1 个月' },
                  { value: '3', label: '3 个月' },
                  { value: '6', label: '6 个月' },
                  { value: '0', label: '永久保留' },
                ]}
              />
            </div>
          </div>
        </Card>

        <Card>
          <h2 className="mb-3 jc-section-title">系统维护</h2>
          <div className="flex flex-wrap gap-2">
            <Btn
              variant="secondary"
              onClick={() => void runMaintenance('backup')}
              loading={maintAction === 'backup'}
              loadingText="备份中…"
              disabled={!!maintAction && maintAction !== 'backup'}
            >
              立即备份数据库
            </Btn>
            <Btn
              variant="secondary"
              onClick={() => void runMaintenance('full-backup')}
              loading={maintAction === 'full-backup'}
              loadingText="完整备份中…"
              disabled={!!maintAction && maintAction !== 'full-backup'}
            >
              建立完整备份
            </Btn>
            <Btn
              variant="secondary"
              onClick={() => void runMaintenance('cleanup-images')}
              loading={maintAction === 'cleanup-images'}
              loadingText="清理中…"
              disabled={!!maintAction && maintAction !== 'cleanup-images'}
            >
              清理过期图片
            </Btn>
            <Btn
              variant="secondary"
              onClick={() => void runMaintenance('integrity')}
              loading={maintAction === 'integrity'}
              loadingText="检查中…"
              disabled={!!maintAction && maintAction !== 'integrity'}
            >
              完整性检查
            </Btn>
          </div>
          <div className="mt-3 text-xs text-[var(--text-muted)]">
            完整备份包含主数据库、PDF、海运文件、商品图、源图与历史导出，并附 v2 校验清单。它不包含备份目录本身、Collector、Hotsnet 浏览器会话、仓库外凭证或外部平台内容；主数据库可能含后端设置和秘密，备份须按敏感本地资产保管。
          </div>
          {maintMsg && <div className="mt-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--info)]">{maintMsg}</div>}
          <div className="mt-3 text-xs text-[var(--text-muted)]">
            最近备份: {settings.last_db_backup_at ? new Date(settings.last_db_backup_at).toLocaleString('zh-CN') : '—'}
            {' · '}
            最近图片清理: {settings.last_image_cleanup_at ? new Date(settings.last_image_cleanup_at).toLocaleString('zh-CN') : '—'}
            {settings.last_image_cleanup_count !== '0' && ` (${settings.last_image_cleanup_count} 张)`}
          </div>
        </Card>
      </div>
    </div>
  );
}
