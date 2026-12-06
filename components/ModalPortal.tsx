'use client';

import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface ModalPortalProps {
  open: boolean;
  onClose: () => void;
  zIndex?: number;
  children: ReactNode;
  closeOnBackdrop?: boolean;
  closeOnEsc?: boolean;
}

export default function ModalPortal({
  open,
  onClose,
  zIndex = 70,
  children,
  closeOnBackdrop = true,
  closeOnEsc = true,
}: ModalPortalProps) {
  useEffect(() => {
    if (!open || !closeOnEsc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, closeOnEsc]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 flex items-center justify-center bg-black/72 p-4 backdrop-blur-[1px]"
      style={{ zIndex }}
      onClick={closeOnBackdrop ? (e) => e.target === e.currentTarget && onClose() : undefined}
      role="presentation"
    >
      <div onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
