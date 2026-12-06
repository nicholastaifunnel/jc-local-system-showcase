'use client';

import { useEffect, useMemo, useState } from 'react';
import JcSelect from '@/components/JcSelect';
import ModalPortal from '@/components/ModalPortal';
import { Btn, Card, Input } from '@/components/ui';
import { useToast } from '@/components/ToastProvider';
import { getActionErrorMessage } from '@/lib/action-feedback';

type ShipmentOption = { id: number; shipmentNo: string; displayName: string; unmatchedCount: number };
type TrackingOption = { id: number; tracking: string; normalizedTracking: string; itemName: string };
type OrderOption = { id: number; orderNo: string; productCount: number; totalActiveProductCount: number; existingInShipmentCount: number; missingCount: number; quantityTotal: number; sourceFilename: string; status: 'available' | 'partial' | 'all_present' | 'empty_invalid'; selectable: boolean; detail?: string };

export default function ManualWholeOrderPullCard() {
  const toast = useToast();
  const [shipments, setShipments] = useState<ShipmentOption[]>([]);
  const [shipmentId, setShipmentId] = useState('');
  const [trackings, setTrackings] = useState<TrackingOption[]>([]);
  const [trackingId, setTrackingId] = useState('');
  const [trackingSearch, setTrackingSearch] = useState('');
  const [pdfTracking, setPdfTracking] = useState('');
  const [orders, setOrders] = useState<OrderOption[] | null>(null);
  const [selectedOrders, setSelectedOrders] = useState<number[]>([]);
  const [finding, setFinding] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [recent, setRecent] = useState<Array<Record<string, unknown>> | null>(null);

  useEffect(() => { fetch('/api/shipments/manual-order-pull/options').then((r) => r.json()).then((d) => setShipments(d.items ?? [])); }, []);
  useEffect(() => {
    setTrackingId(''); setTrackings([]); setOrders(null); setSelectedOrders([]);
    if (!shipmentId) return;
    fetch(`/api/shipments/${shipmentId}/unmatched-trackings`).then((r) => r.json()).then((d) => setTrackings(d.items ?? []));
  }, [shipmentId]);

  const filteredTrackings = useMemo(() => {
    const q = trackingSearch.trim().toUpperCase();
    return !q ? trackings : trackings.filter((item) => `${item.tracking}${item.normalizedTracking}`.includes(q));
  }, [trackings, trackingSearch]);
  const selectedShipment = shipments.find((item) => String(item.id) === shipmentId);
  const selectedTracking = trackings.find((item) => String(item.id) === trackingId);

  const findOrders = async () => {
    if (!shipmentId || !trackingId || !pdfTracking.trim() || finding) { toast.warning('请选择海运批次、实际 Tracking，并输入 PDF 原 Tracking'); return; }
    setFinding(true);
    try {
      const res = await fetch(`/api/orders/by-pdf-tracking?shipmentId=${shipmentId}&tracking=${encodeURIComponent(pdfTracking)}`);
      const data = await res.json();
      if (!res.ok || data.error) { toast.error(getActionErrorMessage(data.error ?? data, '查找订单失败')); return; }
      const result = data.orders ?? [];
      setOrders(result);
      setSelectedOrders(result.filter((item: OrderOption) => item.selectable).map((item: OrderOption) => item.id));
      if (result.length === 0) toast.info('没有找到对应订单');
    } catch (err) { toast.error(getActionErrorMessage(err, '查找订单失败')); }
    finally { setFinding(false); }
  };

  const submit = async () => {
    if (!shipmentId || !trackingId || selectedOrders.length === 0 || pulling) return;
    setPulling(true);
    try {
      const res = await fetch(`/api/shipments/${shipmentId}/manual-order-pulls`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetTrackingId: Number(trackingId), sourcePdfTracking: pdfTracking, orderIds: selectedOrders }) });
      const data = await res.json();
      if (!res.ok || data.error) { toast.error(getActionErrorMessage(data.error ?? data, '整单拉入失败')); return; }
      toast.success('订单已整单拉入点货');
      setSummary(`海运批次：${selectedShipment?.shipmentNo ?? ''}｜实际 Tracking：${selectedTracking?.tracking ?? ''}｜订单：${data.orderCount}个｜商品：${data.productCount}款`);
      setOrders(null); setSelectedOrders([]); setPdfTracking(''); setTrackingId('');
      setTrackings((prev) => prev.filter((item) => String(item.id) !== trackingId));
    } catch (err) { toast.error(getActionErrorMessage(err, '整单拉入失败')); }
    finally { setPulling(false); }
  };

  const loadRecent = async () => {
    const data = await fetch('/api/shipments/manual-order-pulls/recent').then((r) => r.json());
    setRecent(data.items ?? []);
  };
  const undo = async (item: Record<string, unknown>) => {
    const res = await fetch(`/api/shipments/${item.shipment_id}/manual-order-pulls/${item.id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok || data.error) { toast.error(getActionErrorMessage(data.error ?? data, '撤销失败')); return; }
    toast.success('整单拉入已撤销'); await loadRecent();
  };

  return <>
    <Card className="jc-upload-card mb-4" data-testid="manual-whole-order-pull-card">
      <div className="text-sm font-semibold text-[var(--text-primary)]">手动整份 PDF 拉入点货</div>
      <p className="mt-1 text-xs text-[var(--text-muted)]">通过 PDF 任意物流标识查找 PDF，并将该 PDF 的全部当前有效商品加入一个海运批次。</p>
      <div className="mt-3 grid gap-3 md:grid-cols-2 md:items-end min-[1440px]:grid-cols-[1fr_1.25fr_1.25fr_auto]">
        <div><div className="mb-1 text-xs font-medium text-[var(--text-muted)]">海运批次</div><JcSelect value={shipmentId} onChange={setShipmentId} ariaLabel="整单拉入海运批次" className="w-full" options={shipments.map((s) => ({ value: String(s.id), label: `${s.shipmentNo}${s.displayName ? `｜${s.displayName}` : ''} · 未匹配 ${s.unmatchedCount}` }))} /></div>
        <div><div className="mb-1 text-xs font-medium text-[var(--text-muted)]">实际 Tracking</div><Input value={trackingSearch} onChange={setTrackingSearch} placeholder="搜索 Tracking" className="mb-2" /><JcSelect value={trackingId} onChange={setTrackingId} ariaLabel="实际 Tracking" className="w-full" options={filteredTrackings.map((t) => ({ value: String(t.id), label: t.tracking }))} disabled={!shipmentId} /></div>
        <div><div className="mb-1 text-xs font-medium text-[var(--text-muted)]">PDF 原 Tracking</div><Input value={pdfTracking} onChange={setPdfTracking} placeholder="输入或粘贴 PDF 中的运输单号" onKeyDown={(event) => { if (event.key === 'Enter') void findOrders(); }} /></div>
        <Btn onClick={() => void findOrders()} loading={finding} loadingText="查找中…">查找 PDF</Btn>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">{summary && <><span>{summary}</span><Btn variant="ghost" onClick={() => { window.location.href = `/receiving?shipmentId=${shipmentId}`; }}>前往点货</Btn></>}<button type="button" className="text-[var(--info)] hover:text-[var(--accent-primary-hover)]" onClick={() => void loadRecent()}>最近整单拉入</button></div>
    </Card>
    {orders && <ModalPortal open onClose={() => setOrders(null)} zIndex={80}>
      <div className="jc-modal-panel flex max-h-[calc(100vh-48px)] w-[720px] max-w-[calc(100vw-32px)] flex-col p-5">
        <h2 className="text-lg font-semibold text-[var(--text-primary)]">选择要拉入的 PDF</h2>
        <div className="mt-2 text-xs text-[var(--text-secondary)]">海运批次：{selectedShipment?.shipmentNo}｜实际 Tracking：{selectedTracking?.tracking}｜PDF 原 Tracking：{pdfTracking}</div>
        <div className="mt-4 flex-1 space-y-2 overflow-y-auto">
          {orders.map((order) => { const available = order.selectable; const statusText = order.detail ?? (order.status === 'available' ? '可整份拉入' : order.status === 'partial' ? `当前批次已有 ${order.existingInShipmentCount} / ${order.totalActiveProductCount}款商品` : order.status === 'all_present' ? '已全部进入当前海运批次' : '数据异常：没有当前有效商品'); return <label key={order.id} className="flex gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 text-sm"><input type="checkbox" checked={selectedOrders.includes(order.id)} disabled={!available} onChange={(event) => setSelectedOrders((prev) => event.target.checked ? [...prev, order.id] : prev.filter((id) => id !== order.id))} /><span className="min-w-0"><span className="font-medium text-[var(--text-primary)]">PDF 订单：{order.orderNo}</span><span className="mt-1 block text-xs text-[var(--text-secondary)]">商品款数 {order.productCount} · 采购数量 {order.quantityTotal} · {order.sourceFilename}</span><span className={`mt-1 block text-xs ${available ? 'text-emerald-300' : 'text-amber-300'}`}>{statusText}</span></span></label>; })}
        </div>
        <div className="mt-4 flex justify-end gap-2"><Btn variant="ghost" onClick={() => setOrders(null)}>取消</Btn><Btn onClick={() => void submit()} loading={pulling} loadingText="拉入中…" disabled={selectedOrders.length === 0}>整份 PDF 拉入点货</Btn></div>
      </div>
    </ModalPortal>}
    {recent && <ModalPortal open onClose={() => setRecent(null)} zIndex={81}><div className="jc-modal-panel max-h-[calc(100vh-48px)] w-[720px] max-w-[calc(100vw-32px)] overflow-y-auto p-5"><h2 className="text-lg font-semibold text-[var(--text-primary)]">最近整单拉入</h2><div className="mt-3 space-y-2 text-sm">{recent.length === 0 ? <p className="text-[var(--text-muted)]">暂无记录</p> : recent.map((item) => <div key={String(item.id)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3"><div className="font-medium text-[var(--text-primary)]">{String(item.shipment_no)}｜{String(item.order_no_original)}</div><div className="mt-1 text-xs text-[var(--text-secondary)]">实际 Tracking：{String(item.target_tracking_raw)} · PDF Tracking：{String(item.source_pdf_tracking_raw)} · 商品 {String(item.product_count)} 款</div><div className="mt-2 flex items-center justify-between"><span className="text-xs text-[var(--text-muted)]">{String(item.status)}</span>{item.status === 'active' && <Btn variant="ghost" onClick={() => void undo(item)}>撤销整单拉入</Btn>}</div></div>)}</div><div className="mt-4 flex justify-end"><Btn variant="ghost" onClick={() => setRecent(null)}>关闭</Btn></div></div></ModalPortal>}
  </>;
}
