'use client';

import { useCallback, useEffect, useState } from 'react';
import { Btn, Card, Empty, Loading, PageHeader } from '@/components/ui';
import { parseJsonResponse } from '@/lib/fetch-json-client';
import { useToast } from '@/components/ToastProvider';
import { getActionErrorMessage } from '@/lib/action-feedback';

type PendingItem = { id: number; original_name: string; original_color: string; original_spec: string; short_name_error?: string | null };
type BatchItem = { id: number; product_id: number; original_name?: string; status: string; error_code?: string | null; attempt_count: number };
type Batch = {
  id: number; status: string; total_count: number; success_count: number; final_failed_count: number;
  skipped_changed_count: number; cancelled_count: number; retry_count: number; waiting_count: number;
  running_count: number; error_summary_json: string; prompt_tokens: number; completion_tokens: number;
  prompt_cache_hit_tokens?: number; prompt_cache_miss_tokens?: number; items: BatchItem[];
};
const activeStatuses = new Set(['queued', 'running', 'stopping']);

export default function ShortNamesPage() {
  const [items, setItems] = useState<PendingItem[]>([]);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [loading, setLoading] = useState(true);
  const [showFailures, setShowFailures] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const toast = useToast();

  const load = useCallback(async () => {
    const response = await fetch('/api/short-names');
    const data = await response.json();
    setItems(data.items ?? []);
    setBatch(data.activeBatch ?? null);
  }, []);
  const refreshBatch = useCallback(async (batchId?: number) => {
    const response = await fetch('/api/short-names/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'status', batchId }),
    });
    const parsed = await parseJsonResponse<{ batch: Batch | null }>(response);
    if (parsed.ok) setBatch(parsed.data?.batch ?? null);
  }, []);
  useEffect(() => { void load().finally(() => setLoading(false)); }, [load]);
  useEffect(() => {
    if (!batch || !activeStatuses.has(batch.status)) return;
    const timer = window.setInterval(() => void refreshBatch(batch.id), 1000);
    return () => window.clearInterval(timer);
  }, [batch, refreshBatch]);
  useEffect(() => {
    if (batch && !activeStatuses.has(batch.status)) void load();
  }, [batch, load]);

  const action = async (payload: Record<string, unknown>) => {
    try {
      const response = await fetch('/api/short-names/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const parsed = await parseJsonResponse<{ batch: Batch | null; skipped?: boolean; commonFailureReason?: string }>(response);
      if (!parsed.ok || !parsed.data) throw new Error(parsed.error ?? '短名生成请求失败');
      if (parsed.data.skipped) { toast.error(parsed.data.commonFailureReason ?? '尚未设置 DeepSeek API Key'); return; }
      setBatch(parsed.data.batch);
      if (parsed.data.batch && !activeStatuses.has(parsed.data.batch.status)) {
        toast.success(`短名生成完成：成功 ${parsed.data.batch.success_count}，失败 ${parsed.data.batch.final_failed_count}`);
        await load();
      }
    } catch (error) {
      toast.error(getActionErrorMessage(error, '短名生成失败'));
    }
  };
  const failures = batch?.items.filter((item) => item.status === 'final_failed') ?? [];
  const errorSummary = (() => {
    try { return JSON.parse(batch?.error_summary_json || '{}') as Record<string, number>; } catch { return {}; }
  })();
  const processing = batch ? batch.success_count + batch.final_failed_count + batch.skipped_changed_count + batch.cancelled_count + batch.running_count : 0;

  return (
    <div className="jc-page">
      <PageHeader
        title="短名优化"
        subtitle={`待处理 ${items.length} 条`}
        action={<Btn onClick={() => void action({ action: 'start' })} loading={Boolean(batch && activeStatuses.has(batch.status))} disabled={items.length === 0 || Boolean(batch && activeStatuses.has(batch.status))}>生成全部待处理（{items.length}）</Btn>}
      />
      {batch && (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm text-[var(--text-secondary)]">批次 #{batch.id} · {batch.status}</div>
              <div className="mt-1 text-lg">进度 {Math.min(processing, batch.total_count)} / {batch.total_count}</div>
            </div>
            {activeStatuses.has(batch.status) && <Btn onClick={() => void action({ action: 'stop', batchId: batch.id })}>停止后续处理</Btn>}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span className="text-emerald-300">成功 {batch.success_count}</span>
            <span className="text-red-300">失败 {batch.final_failed_count}</span>
            <span>跳过已修改 {batch.skipped_changed_count}</span>
            <span>重试 {batch.retry_count}</span>
            <span>等待 {batch.waiting_count}</span>
          </div>
          {!activeStatuses.has(batch.status) && (
            <div className="mt-4 flex flex-wrap gap-2">
              <Btn onClick={() => setShowFailures((value) => !value)} disabled={!failures.length}>查看失败</Btn>
              <Btn onClick={() => void action({ action: 'regenerate_failed', batchId: batch.id })} disabled={!failures.length}>重新生成失败项</Btn>
              <Btn onClick={() => setShowDetails((value) => !value)}>查看技术详情</Btn>
            </div>
          )}
          {Object.keys(errorSummary).length > 0 && <div className="mt-3 text-sm text-amber-300">失败原因：{Object.entries(errorSummary).map(([code, count]) => `${code} (${count})`).join('，')}</div>}
          {showFailures && <div className="mt-3 space-y-2 text-sm">{failures.map((item) => <div key={item.id} className="rounded-lg bg-red-950/20 px-3 py-2">#{item.product_id} {item.original_name ?? ''}：{item.error_code ?? '生成失败'} <button className="ml-2 underline" onClick={() => void action({ action: 'regenerate_one', productId: item.product_id })}>重新生成</button></div>)}</div>}
          {showDetails && (
            <pre className="mt-3 overflow-auto rounded-lg bg-black/20 p-3 text-xs text-[var(--text-secondary)]">
              {JSON.stringify(
                {
                  prompt_tokens: batch.prompt_tokens,
                  completion_tokens: batch.completion_tokens,
                  prompt_cache_hit_tokens: batch.prompt_cache_hit_tokens ?? 0,
                  prompt_cache_miss_tokens: batch.prompt_cache_miss_tokens ?? 0,
                  retries: batch.retry_count,
                  concurrency: 4,
                },
                null,
                2,
              )}
            </pre>
          )}
        </Card>
      )}
      {loading ? <Loading /> : items.length === 0 ? <Empty text="所有商品短名已优化" /> : (
        <Card className="overflow-x-auto p-0">
          <table><thead><tr><th>ID</th><th>名称</th><th>颜色</th><th>规格</th><th>错误</th></tr></thead>
            <tbody>{items.map((item) => <tr key={item.id}><td className="font-mono text-[var(--text-muted)]">{item.id}</td><td>{item.original_name}</td><td>{item.original_color || '-'}</td><td>{item.original_spec || '-'}</td><td className="text-red-300">{item.short_name_error ?? '-'}</td></tr>)}</tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
