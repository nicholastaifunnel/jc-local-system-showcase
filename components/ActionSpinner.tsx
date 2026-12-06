'use client';

export function ActionSpinner({ className = '' }: { className?: string }) {
  return (
    <span
      className={`jc-action-spinner inline-block shrink-0 rounded-full border-2 border-current border-r-transparent ${className}`}
      aria-hidden="true"
      data-testid="action-spinner"
    />
  );
}
