'use client';

import { Btn } from '@/components/ui';

export default function TransformationCancelDialog({
  title,
  message,
  confirmLabel,
  onConfirm,
  onClose,
  loading,
  blocked,
  blockReason,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
  loading?: boolean;
  blocked?: boolean;
  blockReason?: string | null;
}) {
  return (
    <div className="jc-modal-panel w-full max-w-md border-red-900/50 p-5">
      <h3 className="text-lg font-semibold text-red-300">{title}</h3>
      <p className="mt-2 text-sm text-slate-300">{message}</p>
      {blocked && blockReason && (
        <p className="mt-2 text-xs text-amber-400">{blockReason}</p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Btn type="button" variant="ghost" onClick={onClose}>
          返回
        </Btn>
        <Btn type="button" variant="danger" onClick={onConfirm} disabled={loading || blocked}>
          {loading ? '处理中...' : confirmLabel}
        </Btn>
      </div>
    </div>
  );
}
