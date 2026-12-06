'use client';

import type { InputHTMLAttributes } from 'react';
import JcSelect, { type JcSelectOption } from '@/components/JcSelect';
import ActionButton, { type ActionButtonProps } from '@/components/ActionButton';

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[26px] font-semibold leading-tight text-[var(--text-primary)]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-[var(--text-muted)]">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

export function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`jc-panel rounded-lg p-4 ${className}`}>{children}</div>;
}

/** Primary action button with optional loading / success feedback. */
export function Btn({
  children,
  onClick,
  disabled,
  variant = 'primary',
  type = 'button',
  className = '',
  loading,
  loadingText,
  success,
  successText,
  ...rest
}: {
  children: React.ReactNode;
  onClick?: ActionButtonProps['onClick'];
  disabled?: boolean;
  variant?: ActionButtonProps['variant'];
  type?: 'button' | 'submit';
  className?: string;
  loading?: boolean;
  loadingText?: string;
  success?: boolean;
  successText?: string;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'disabled' | 'type' | 'onClick'>) {
  return (
    <ActionButton
      onClick={onClick}
      disabled={disabled}
      variant={variant}
      type={type}
      className={className}
      loading={loading}
      loadingText={loadingText}
      success={success}
      successText={successText}
      {...rest}
    >
      {children}
    </ActionButton>
  );
}

export function Input({
  value,
  onChange,
  placeholder,
  type = 'text',
  className = '',
  ...rest
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  className?: string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  return (
    <input
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className={`h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-disabled)] focus:border-[var(--accent-primary)] disabled:cursor-not-allowed disabled:text-[var(--text-disabled)] ${className}`}
      {...rest}
    />
  );
}

export function Select({
  value,
  onChange,
  options,
  className = '',
  placeholder,
  disabled,
  id,
  name,
  'aria-label': ariaLabel,
  'data-testid': dataTestId,
}: {
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string; disabled?: boolean }>;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  name?: string;
  'aria-label'?: string;
  'data-testid'?: string;
}) {
  return (
    <JcSelect
      value={value}
      onChange={onChange}
      options={options as JcSelectOption[]}
      className={className}
      placeholder={placeholder}
      disabled={disabled}
      id={id}
      name={name}
      ariaLabel={ariaLabel}
      data-testid={dataTestId}
    />
  );
}

export function StatCard({ label, value, accent }: { label: string; value: string | number; accent?: boolean }) {
  return (
    <div className="jc-panel rounded-lg p-4">
      <div className="text-xs font-medium text-[var(--text-muted)]">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${accent ? 'text-[var(--info)]' : 'text-[var(--text-primary)]'}`}>{value}</div>
    </div>
  );
}

export function Badge({ children, tone = 'default' }: { children: React.ReactNode; tone?: 'default' | 'warn' | 'ok' | 'error' }) {
  const tones = {
    default: 'border-[var(--border-default)] bg-[var(--bg-hover)] text-[var(--text-secondary)]',
    warn: 'border-amber-700/40 bg-amber-950/45 text-amber-300',
    ok: 'border-emerald-800/40 bg-emerald-950/45 text-emerald-300',
    error: 'border-red-800/50 bg-red-950/55 text-red-300',
  };
  return <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export function Loading({ text = '加载中...' }: { text?: string }) {
  return (
    <div className="py-12 text-center text-sm text-slate-500" data-testid="page-loading">
      {text}
    </div>
  );
}

export function Empty({ text = '暂无数据' }: { text?: string }) {
  return <div className="rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] py-10 text-center text-sm text-[var(--text-muted)]">{text}</div>;
}
