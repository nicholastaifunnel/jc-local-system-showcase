'use client';

import { useEffect, useState } from 'react';
import { PageHeader, StatCard, Card, Loading } from '@/components/ui';

interface DashboardStats {
  pendingShortNames: number;
  productsNotInShipment: number;
  shipmentCount: number;
  unmatchedTracking: number;
  draftReceiving: number;
  confirmedExportable: number;
  lastBackup: string;
  lastImageCleanup: string;
  lastImageCleanupCount: string;
}

function formatTime(iso: string) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('zh-CN');
  } catch {
    return iso;
  }
}

export default function DashboardPage() {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/dashboard')
      .then((r) => r.json())
      .then(setStats)
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="jc-page">
      <PageHeader title="控制台" subtitle="系统概览与待办统计" />
      {loading ? (
        <Loading />
      ) : stats ? (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
            <StatCard label="待优化短名" value={stats.pendingShortNames} accent={stats.pendingShortNames > 0} />
            <StatCard label="未入海运商品" value={stats.productsNotInShipment} />
            <StatCard label="海运单数" value={stats.shipmentCount} />
            <StatCard label="未匹配 Tracking" value={stats.unmatchedTracking} accent={stats.unmatchedTracking > 0} />
            <StatCard label="点货草稿" value={stats.draftReceiving} />
            <StatCard label="可导出商品" value={stats.confirmedExportable} accent={stats.confirmedExportable > 0} />
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <Card>
              <div className="text-xs text-[var(--text-muted)]">最近数据库备份</div>
              <div className="mt-1 text-sm text-[var(--text-secondary)]">{formatTime(stats.lastBackup)}</div>
            </Card>
            <Card>
              <div className="text-xs text-[var(--text-muted)]">最近图片清理</div>
              <div className="mt-1 text-sm text-[var(--text-secondary)]">
                {formatTime(stats.lastImageCleanup)}
                {stats.lastImageCleanupCount !== '0' && (
                  <span className="ml-2 text-[var(--text-muted)]">（删除 {stats.lastImageCleanupCount} 张）</span>
                )}
              </div>
            </Card>
          </div>
        </>
      ) : (
        <div className="text-sm text-red-400">加载失败</div>
      )}
    </div>
  );
}
