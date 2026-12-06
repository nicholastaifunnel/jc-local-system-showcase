'use client';

import type { RefObject } from 'react';

interface ReceivingCodeInputProps {
  recordId: number;
  value: string;
  onChange: (value: string) => void;
  inputRef?: RefObject<HTMLInputElement | null> | ((el: HTMLInputElement | null) => void);
  suggestedCode?: string | null;
  onFillSuggested?: (receivingRecordId: number) => void;
  onCodeFocus?: (receivingRecordId: number) => void;
  onCodeBlur?: (receivingRecordId: number, value: string) => void;
  readOnly?: boolean;
}

export default function ReceivingCodeInput({
  recordId,
  value,
  onChange,
  inputRef,
  suggestedCode,
  onFillSuggested,
  onCodeFocus,
  onCodeBlur,
  readOnly = false,
}: ReceivingCodeInputProps) {
  const inputId = `receiving-code-${recordId}`;

  return (
    <div className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
      <input
        ref={inputRef}
        id={inputId}
        name={inputId}
        type="text"
        value={value}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => onCodeFocus?.(recordId)}
        onBlur={(e) => onCodeBlur?.(recordId, e.target.value)}
        data-testid={`product-code-input-${recordId}`}
        className="h-9 min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3 font-mono text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] read-only:cursor-default read-only:bg-[var(--bg-panel)] read-only:text-[var(--text-secondary)]"
      />
      {suggestedCode && !value.trim() && onFillSuggested && !readOnly && (
        <button
          type="button"
          data-testid={`fill-suggested-code-${recordId}`}
          onMouseDown={(mouseEvent) => {
            // Keep focus from jumping to the first code input when this button unmounts after fill.
            mouseEvent.preventDefault();
          }}
          onClick={() => {
            onFillSuggested(recordId);
          }}
          className="inline-flex h-9 min-w-[54px] shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel-elevated)] px-3 text-xs font-semibold text-[var(--info)] hover:border-[var(--accent-primary)] hover:bg-[var(--bg-hover)]"
        >
          填入
        </button>
      )}
    </div>
  );
}
