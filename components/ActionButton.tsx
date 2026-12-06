'use client';

import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { ActionSpinner } from '@/components/ActionSpinner';

const variants = {
  primary:
    'border border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--text-primary)] hover:bg-[var(--accent-primary-hover)] disabled:border-[var(--border-default)] disabled:bg-[var(--bg-selected)] disabled:text-[var(--text-disabled)]',
  secondary:
    'border border-[var(--border-default)] bg-[var(--bg-panel-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
  danger:
    'border border-red-800/70 bg-red-950/70 text-red-100 hover:border-red-700 hover:bg-red-900/80',
  ghost:
    'border border-transparent bg-transparent text-[var(--text-muted)] hover:border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
} as const;

export type ActionButtonVariant = keyof typeof variants;

export type ActionButtonProps = {
  children: ReactNode;
  loading?: boolean;
  loadingText?: string;
  success?: boolean;
  successText?: string;
  disabled?: boolean;
  variant?: ActionButtonVariant;
  type?: 'button' | 'submit';
  className?: string;
  onClick?: ButtonHTMLAttributes<HTMLButtonElement>['onClick'];
  'aria-label'?: string;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'disabled' | 'type' | 'onClick'>;

export default function ActionButton({
  children,
  loading = false,
  loadingText,
  success = false,
  successText,
  disabled = false,
  variant = 'primary',
  type = 'button',
  className = '',
  onClick,
  ...rest
}: ActionButtonProps) {
  const isDisabled = disabled || loading;
  const label = loading ? loadingText ?? children : success && successText ? successText : children;

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      aria-disabled={isDisabled || undefined}
      data-loading={loading ? 'true' : undefined}
      data-success={success ? 'true' : undefined}
      className={`jc-action-btn inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-70 ${variants[variant]} ${className}`}
      {...rest}
    >
      {loading ? <ActionSpinner className="h-3.5 w-3.5" /> : null}
      {!loading && success ? (
        <span aria-hidden="true" className="text-emerald-300" data-testid="action-success-icon">
          ✓
        </span>
      ) : null}
      <span className="jc-action-btn-label">{label}</span>
    </button>
  );
}
