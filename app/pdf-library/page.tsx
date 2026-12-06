'use client';

import { useCallback, useEffect, useState } from 'react';
import { PageHeader, Card, Input, Select, Btn, Badge, Loading, Empty } from '@/components/ui';
import { useToast } from '@/components/ToastProvider';

interface PdfDoc {
  id: number;
  originalFilename: string;
  sourceSubfolder: string;
  parseStatus: string;
  orderCount: number;
  totalRmb: number;
  importedAt: string;
  productCount: number;
  parserVersion: string | null;
  downloadName: string;
}

export default function PdfLibraryPage() {
  const [items, setItems] = useState<PdfDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [subfolder, setSubfolder] = useState('');
  const [parseStatus, setParseStatus] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const toast = useToast();

  const load = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (subfolder) params.set('subfolder', subfolder);
    if (parseStatus) params.set('parseStatus', parseStatus);
    fetch(`/api/pdf-library?${params}`)
      .then((r) => r.json())
      .then((d) => setItems(d.items ?? []))
      .finally(() => setLoading(false));
  }, [search, subfolder, parseStatus]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleSelect = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const downloadSingle = (id: number) => {
    window.open(`/api/pdf-library/download?id=${id}`, '_blank');
    toast.info('下载已开始');
  };

  const downloadSelected = () => {
    if (selected.size === 0) return;
    window.open(`/api/pdf-library/download?ids=${Array.from(selected).join(',')}`, '_blank');
    toast.info(`已开始下载 ${selected.size} 份 PDF`);
  };

  return (
    <div className="jc-page">
      <PageHeader
        title="PDF资料库"
        subtitle={`共 ${items.length} 份文档`}
        action={
          selected.size > 0 ? (
            <Btn onClick={downloadSelected}>下载选中 ({selected.size})</Btn>
          ) : null
        }
      />

      <div className="mb-4 flex flex-wrap gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
        <Input value={search} onChange={setSearch} placeholder="搜索文件名..." className="w-56" />
        <Input value={subfolder} onChange={setSubfolder} placeholder="子文件夹..." className="w-40" />
        <Select
          value={parseStatus}
          onChange={setParseStatus}
          aria-label="解析状态"
          options={[
            { value: '', label: '全部状态' },
            { value: 'success', label: '解析成功' },
            { value: 'parse_failed', label: '解析失败' },
          ]}
        />
        <Btn variant="secondary" onClick={load}>
          筛选
        </Btn>
      </div>

      {loading ? (
        <Loading />
      ) : items.length === 0 ? (
        <Empty />
      ) : (
        <Card className="overflow-x-auto p-0">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={selected.size === items.length && items.length > 0}
                    onChange={(e) => setSelected(e.target.checked ? new Set(items.map((i) => i.id)) : new Set())}
                  />
                </th>
                <th>下载名</th>
                <th>子文件夹</th>
                <th>订单</th>
                <th>商品</th>
                <th>金额 RMB</th>
                <th>状态</th>
                <th>解析器</th>
                <th>导入时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((doc) => (
                <tr key={doc.id}>
                  <td>
                    <input type="checkbox" checked={selected.has(doc.id)} onChange={() => toggleSelect(doc.id)} />
                  </td>
                  <td className="max-w-56 truncate text-sm">{doc.downloadName}</td>
                  <td className="text-[var(--text-muted)]">{doc.sourceSubfolder || '—'}</td>
                  <td>{doc.orderCount}</td>
                  <td>{doc.productCount}</td>
                  <td>{doc.totalRmb.toFixed(2)}</td>
                  <td>
                    <Badge tone={doc.parseStatus === 'success' ? 'ok' : 'error'}>
                      {doc.parseStatus === 'success' ? '成功' : '失败'}
                    </Badge>
                  </td>
                  <td className="text-xs text-[var(--text-muted)]">{doc.parserVersion || '未记录'}</td>
                  <td className="text-xs text-[var(--text-muted)]">{new Date(doc.importedAt).toLocaleString('zh-CN')}</td>
                  <td>
                    <Btn variant="ghost" onClick={() => downloadSingle(doc.id)}>
                      下载
                    </Btn>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
