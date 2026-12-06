'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader, Card, Btn, Badge, Input, Loading, Empty } from '@/components/ui';
import { formatShipmentLabel } from '@/lib/receiving-ui';
import type { ShipmentCompletionSummary } from '@/lib/shipment-workflow';
import { getActionErrorMessage } from '@/lib/action-feedback';
import { useToast } from '@/components/ToastProvider';
import ManualWholeOrderPullCard from '@/components/ManualWholeOrderPullCard';

type WorkflowFilter = 'in_progress' | 'completed' | 'all';

interface Shipment {
  id: number;
  shipment_no: string;
  display_name: string;
  imported_at: string;
  tracking_count: number;
  linked_count: number;
  unmatched_count: number;
  workflowStatus?: string;
  completedAt?: string | null;
  lastExportedAt?: string | null;
}

interface ParsePreview {
  shipmentNo: string;
  trackingCount: number;
  trackingItems: Array<{ tracking: string; itemName: string }>;
  warnings: string[];
  filename: string;
}

interface Counts {
  in_progress: number;
  completed: number;
  all: number;
}

export default function ShipmentsPage() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [counts, setCounts] = useState<Counts>({ in_progress: 0, completed: 0, all: 0 });
  const [workflowFilter, setWorkflowFilter] = useState<WorkflowFilter>('in_progress');
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<ParsePreview | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [matching, setMatching] = useState<number | null>(null);
  const [editing, setEditing] = useState<Shipment | null>(null);
  const [editName, setEditName] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [completeTarget, setCompleteTarget] = useState<Shipment | null>(null);
  const [completeSummary, setCompleteSummary] = useState<ShipmentCompletionSummary | null>(null);
  const [completeLoading, setCompleteLoading] = useState(false);
  const [forceComplete, setForceComplete] = useState(false);
  const [reopenTarget, setReopenTarget] = useState<Shipment | null>(null);
  const [viewTarget, setViewTarget] = useState<Shipment | null>(null);
  const toast = useToast();

  const load = useCallback(() => {
    setLoading(true);
    fetch(`/api/shipments?workflowStatus=${workflowFilter}`)
      .then((r) => r.json())
      .then((d) => {
        setShipments(d.items ?? []);
        if (d.counts) setCounts(d.counts);
      })
      .finally(() => setLoading(false));
  }, [workflowFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const filterTabs = useMemo(
    () =>
      [
        { value: 'in_progress' as const, label: '未完成', count: counts.in_progress },
        { value: 'completed' as const, label: '已完成', count: counts.completed },
        { value: 'all' as const, label: '全部', count: counts.all },
      ] as const,
    [counts],
  );

  const setFeedback = (message: string, tone: 'success' | 'error' | 'info' = 'info') => {
    setNotice(message);
    if (tone === 'success') toast.success(message);
    else if (tone === 'error') toast.error(message);
    else toast.info(message);
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch('/api/shipments/parse', { method: 'POST', body: formData });
    const data = await res.json();
    if (data.error) {
      setFeedback(getActionErrorMessage(data.error), 'error');
      setPreview(null);
    } else {
      setPreview(data);
      setDisplayName(data.shipmentNo);
    }
  };

  const confirmImport = async () => {
    if (!selectedFile || importing) return;
    setImporting(true);
    const formData = new FormData();
    formData.append('file', selectedFile);
    formData.append('displayName', displayName);
    try {
      const res = await fetch('/api/shipments/import', { method: 'POST', body: formData });
      const data = await res.json();
      if (data.error) {
        setFeedback(getActionErrorMessage(data.error), 'error');
      } else {
        const linked = data.matchSummary?.linkedProducts;
        setFeedback(
          typeof linked === 'number' ? `海运批次已导入，匹配商品 ${linked} 件` : '海运批次已导入',
          'success',
        );
        setPreview(null);
        setSelectedFile(null);
        if (fileRef.current) fileRef.current.value = '';
        load();
      }
    } catch (err) {
      setFeedback(getActionErrorMessage(err, '海运导入失败'), 'error');
    } finally {
      setImporting(false);
    }
  };

  const rematch = async (id: number) => {
    if (matching != null) return;
    if (!window.confirm('重新匹配只会为当前海运批次增量加入新商品，现有点货资料不会改变。是否继续？')) return;
    setMatching(id);
    try {
      const res = await fetch(`/api/shipments/${id}/match`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shipmentId: id, confirm: true }),
      });
      const data = await res.json();
      if (data.error) setFeedback(getActionErrorMessage(data.error), 'error');
      else {
        const added = data.linkedProducts ?? 0;
        setFeedback(
          added === 0
            ? '没有发现需要新增的商品，现有点货资料未改变。'
            : `重新匹配完成：新增 PDF ${data.newlyAttachedPdfCount ?? 0} 份，新增商品 ${added} 件，已存在跳过 ${data.existingProductsSkipped ?? 0} 件，已完成商品未改变。`,
          'success',
        );
        load();
      }
    } catch (err) {
      setFeedback(getActionErrorMessage(err, '重新匹配失败'), 'error');
    } finally {
      setMatching(null);
    }
  };

  const openEdit = (s: Shipment) => {
    setEditing(s);
    setEditName(s.display_name ?? '');
  };

  const saveEditName = async () => {
    if (!editing || savingName) return;
    setSavingName(true);
    try {
      const res = await fetch(`/api/shipments/${editing.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: editName }),
      });
      const data = await res.json();
      if (data.error) setFeedback(getActionErrorMessage(data.error), 'error');
      else {
        setFeedback('海运名称已更新', 'success');
        setEditing(null);
        load();
      }
    } catch (err) {
      setFeedback(getActionErrorMessage(err, '更新名称失败'), 'error');
    } finally {
      setSavingName(false);
    }
  };

  const openComplete = async (s: Shipment) => {
    setCompleteTarget(s);
    setForceComplete(false);
    setCompleteSummary(null);
    setCompleteLoading(true);
    try {
      const res = await fetch(`/api/shipments/${s.id}/workflow-status`);
      const data = await res.json();
      if (data.error) {
        setFeedback(getActionErrorMessage(data.error), 'error');
        setCompleteTarget(null);
      } else {
        setCompleteSummary(data.summary);
      }
    } catch (err) {
      setFeedback(getActionErrorMessage(err, '加载完成摘要失败'), 'error');
      setCompleteTarget(null);
    } finally {
      setCompleteLoading(false);
    }
  };

  const confirmComplete = async () => {
    if (!completeTarget) return;
    setCompleteLoading(true);
    try {
      const res = await fetch(`/api/shipments/${completeTarget.id}/workflow-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed', force: forceComplete }),
      });
      const data = await res.json();
      if (data.error) {
        setFeedback(getActionErrorMessage(data.error), 'error');
        return;
      }
      if (data.requiresConfirmation) {
        setCompleteSummary(data.summary);
        setForceComplete(true);
        return;
      }
      setFeedback(`海运批次已标记完成：${formatShipmentLabel(completeTarget.shipment_no, completeTarget.display_name)}`, 'success');
      setCompleteTarget(null);
      setCompleteSummary(null);
      setForceComplete(false);
      load();
    } catch (err) {
      setFeedback(getActionErrorMessage(err, '标记完成失败'), 'error');
    } finally {
      setCompleteLoading(false);
    }
  };

  const confirmReopen = async () => {
    if (!reopenTarget || completeLoading) return;
    setCompleteLoading(true);
    try {
      const res = await fetch(`/api/shipments/${reopenTarget.id}/workflow-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'in_progress' }),
      });
      const data = await res.json();
      if (data.error) setFeedback(getActionErrorMessage(data.error), 'error');
      else {
        setFeedback(`海运批次已重新开启：${formatShipmentLabel(reopenTarget.shipment_no, reopenTarget.display_name)}`, 'success');
        setReopenTarget(null);
        load();
      }
    } catch (err) {
      setFeedback(getActionErrorMessage(err, '重新开启失败'), 'error');
    } finally {
      setCompleteLoading(false);
    }
  };

  return (
    <div className="jc-page">
      <PageHeader title="海运" subtitle={notice ?? '导入集运 Excel 并自动匹配商品'} />

      <Card className="jc-upload-card mb-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <div className="mb-1 text-xs font-medium text-[var(--text-muted)]">选择 Excel 文件</div>
            <input ref={fileRef} type="file" accept=".xlsx,.xls" onChange={handleFile} className="text-sm text-[var(--text-secondary)]" />
          </div>
          {preview && (
            <>
              <div>
                <div className="mb-1 text-xs font-medium text-[var(--text-muted)]">显示名称</div>
                <Input value={displayName} onChange={setDisplayName} className="w-48" />
              </div>
              <Btn onClick={() => void confirmImport()} loading={importing} loadingText="导入中…" disabled={!preview}>
                {`确认导入 (${preview.trackingCount} 条)`}
              </Btn>
            </>
          )}
        </div>
        {preview && (
          <div className="mt-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 text-sm">
            <div className="font-medium text-[var(--info)]">集运单号: {preview.shipmentNo}</div>
            <div className="mt-1 text-[var(--text-muted)]">预览前 5 条 Tracking:</div>
            <ul className="mt-1 space-y-0.5 text-xs text-[var(--text-secondary)]">
              {preview.trackingItems.slice(0, 5).map((t, i) => (
                <li key={i}>
                  {t.tracking} {t.itemName && ` - ${t.itemName}`}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      <ManualWholeOrderPullCard />

      <div className="mb-4 inline-flex rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] p-1" data-testid="shipment-workflow-filter">
        {filterTabs.map((tab) => (
          <button
            key={tab.value}
            type="button"
            onClick={() => setWorkflowFilter(tab.value)}
            className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
              workflowFilter === tab.value
                ? 'bg-[var(--bg-selected)] font-medium text-[var(--info)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
            data-testid={`shipment-filter-${tab.value}`}
          >
            {tab.label} {tab.count}
          </button>
        ))}
      </div>

      {loading ? (
        <Loading />
      ) : shipments.length === 0 ? (
        <Empty text={workflowFilter === 'in_progress' ? '暂无未完成海运批次' : '暂无海运单'} />
      ) : (
        <Card className="overflow-x-auto p-0">
          <table>
            <thead>
              <tr>
                <th>单号</th>
                <th>名称</th>
                <th>状态</th>
                <th>Tracking</th>
                <th>已关联</th>
                <th>未匹配</th>
                <th>导入时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {shipments.map((s) => {
                const completed = s.workflowStatus === 'completed';
                return (
                  <tr key={s.id} data-testid={`shipment-row-${s.id}`}>
                    <td className="font-mono text-[var(--info)]">{s.shipment_no}</td>
                    <td>{formatShipmentLabel(s.shipment_no, s.display_name)}</td>
                    <td>
                      {completed ? (
                        <Badge tone="ok">已完成</Badge>
                      ) : (
                        <Badge tone="default">未完成</Badge>
                      )}
                    </td>
                    <td>{s.tracking_count}</td>
                    <td>{s.linked_count}</td>
                    <td>
                      {s.unmatched_count > 0 ? (
                        <Badge tone="warn">{s.unmatched_count}</Badge>
                      ) : (
                        <Badge tone="ok">0</Badge>
                      )}
                    </td>
                    <td className="text-xs text-[var(--text-muted)]">{new Date(s.imported_at).toLocaleString('zh-CN')}</td>
                    <td className="space-x-2">
                      {completed ? (
                        <>
                          <Btn variant="ghost" onClick={() => setViewTarget(s)} data-testid={`view-shipment-${s.id}`}>
                            查看
                          </Btn>
                          <Btn variant="secondary" onClick={() => setReopenTarget(s)} data-testid={`reopen-shipment-${s.id}`}>
                            重新开启
                          </Btn>
                          <Btn
                            variant="ghost"
                            disabled
                            title="请先重新开启该海运批次"
                            data-testid={`rematch-shipment-${s.id}`}
                          >
                            重新匹配
                          </Btn>
                        </>
                      ) : (
                        <>
                          <Btn variant="ghost" onClick={() => openEdit(s)} data-testid={`edit-shipment-name-${s.id}`}>
                            修改名称
                          </Btn>
                          <Btn
                            variant="secondary"
                            onClick={() => void rematch(s.id)}
                            loading={matching === s.id}
                            loadingText="匹配中…"
                            disabled={matching != null && matching !== s.id}
                            data-testid={`rematch-shipment-${s.id}`}
                          >
                            重新匹配
                          </Btn>
                          <Btn
                            onClick={() => void openComplete(s)}
                            loading={completeLoading && completeTarget?.id === s.id}
                            loadingText="处理中…"
                            data-testid={`complete-shipment-${s.id}`}
                          >
                            标记已完成
                          </Btn>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}

      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="jc-modal-panel w-full max-w-md p-5">
            <h2 className="text-lg font-semibold text-[var(--text-primary)]">修改批次名称</h2>
            <div className="mt-3 space-y-3 text-sm">
              <DetailRow label="海运批次编号" value={editing.shipment_no} />
              <div>
                <div className="mb-1 text-xs text-[var(--text-muted)]">批次名称</div>
                <Input value={editName} onChange={setEditName} placeholder="可留空" />
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Btn variant="ghost" onClick={() => setEditing(null)}>
                取消
              </Btn>
              <Btn onClick={() => void saveEditName()} loading={savingName} loadingText="保存中…">
                保存
              </Btn>
            </div>
          </div>
        </div>
      )}

      {completeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" data-testid="complete-shipment-modal">
          <div className="jc-modal-panel w-full max-w-lg p-5">
            <h2 className="text-lg font-semibold text-[var(--text-primary)]">标记已完成</h2>
            {completeLoading && !completeSummary ? (
              <Loading />
            ) : completeSummary ? (
              <div className="mt-3 space-y-2 text-sm text-[var(--text-secondary)]">
                <DetailRow
                  label="海运批次"
                  value={formatShipmentLabel(completeSummary.shipmentNo, completeSummary.displayName)}
                />
                <DetailRow label="商品总数" value={String(completeSummary.totalProducts)} />
                <DetailRow label="已确认" value={String(completeSummary.confirmedCount)} />
                <DetailRow label="待点货" value={String(completeSummary.pendingCount)} />
                <DetailRow label="缺商品编号" value={String(completeSummary.missingCodeCount)} />
                <DetailRow label="未匹配 Tracking" value={String(completeSummary.unmatchedTrackingCount)} />
                <DetailRow
                  label="最后 Export"
                  value={
                    completeSummary.lastExportedAt
                      ? new Date(completeSummary.lastExportedAt).toLocaleString('zh-CN')
                      : '尚未 Export'
                  }
                />
                {completeSummary.hasIncompleteWork && (
                  <div className="rounded-lg border border-amber-700/40 bg-amber-950/35 px-3 py-2 text-amber-200" data-testid="complete-incomplete-warning">
                    该批次仍有未完成资料。
                    {forceComplete ? ' 再次确认后将仍然标记已完成。' : ''}
                  </div>
                )}
                <p className="text-[var(--text-muted)]">
                  标记完成后，该批次会从点货和商品池的默认未完成列表隐藏。所有资料仍会保留，可随时重新开启。
                </p>
              </div>
            ) : null}
            <div className="mt-4 flex justify-end gap-2">
              <Btn
                variant="ghost"
                onClick={() => {
                  setCompleteTarget(null);
                  setCompleteSummary(null);
                  setForceComplete(false);
                }}
              >
                取消
              </Btn>
              <Btn onClick={() => void confirmComplete()} loading={completeLoading} loadingText="处理中…" disabled={!completeSummary} data-testid="confirm-complete-shipment">
                {forceComplete ? '仍然标记已完成' : '确认标记已完成'}
              </Btn>
            </div>
          </div>
        </div>
      )}

      {reopenTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" data-testid="reopen-shipment-modal">
          <div className="jc-modal-panel w-full max-w-md p-5">
            <h2 className="text-lg font-semibold text-[var(--text-primary)]">重新开启</h2>
            <p className="mt-3 text-sm text-[var(--text-secondary)]">
              重新开启后，该批次会重新出现在点货和商品池的未完成列表，并恢复编辑操作。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Btn variant="ghost" onClick={() => setReopenTarget(null)}>
                取消
              </Btn>
              <Btn variant="secondary" onClick={() => void confirmReopen()} loading={completeLoading} loadingText="开启中…" data-testid="confirm-reopen-shipment">
                确认重新开启
              </Btn>
            </div>
          </div>
        </div>
      )}

      {viewTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="jc-modal-panel w-full max-w-md p-5">
            <h2 className="text-lg font-semibold text-[var(--text-primary)]">海运批次详情</h2>
            <div className="mt-3 space-y-2 text-sm">
              <DetailRow label="编号" value={viewTarget.shipment_no} />
              <DetailRow label="名称" value={viewTarget.display_name || '—'} />
              <DetailRow label="状态" value="已完成" />
              <DetailRow
                label="完成时间"
                value={viewTarget.completedAt ? new Date(viewTarget.completedAt).toLocaleString('zh-CN') : '—'}
              />
              <DetailRow label="Tracking" value={String(viewTarget.tracking_count)} />
              <DetailRow label="已关联" value={String(viewTarget.linked_count)} />
              <DetailRow label="未匹配" value={String(viewTarget.unmatched_count)} />
            </div>
            <div className="mt-4 flex justify-end">
              <Btn variant="ghost" onClick={() => setViewTarget(null)}>
                关闭
              </Btn>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] gap-2">
      <div className="text-[var(--text-muted)]">{label}</div>
      <div className="text-[var(--text-secondary)]">{value}</div>
    </div>
  );
}
