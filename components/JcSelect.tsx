'use client';

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  computeSelectMenuPosition,
  moveActiveOptionIndex,
  type JcSelectOption,
} from '@/lib/jc-select';

export type { JcSelectOption };

export type JcSelectProps = {
  value: string;
  options: JcSelectOption[];
  onValueChange?: (value: string) => void;
  onChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
  name?: string;
  className?: string;
  menuClassName?: string;
  emptyText?: string;
  menuZIndex?: number;
  'data-testid'?: string;
};

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      className={`h-4 w-4 shrink-0 text-[var(--select-muted)] transition-transform ${open ? 'rotate-180' : ''}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 7.5 10 12.5 15 7.5" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3.2 8.2 6.4 11.2 12.8 4.6" />
    </svg>
  );
}

export default function JcSelect({
  value,
  options,
  onValueChange,
  onChange,
  placeholder = '请选择',
  disabled = false,
  ariaLabel,
  id,
  name,
  className = '',
  menuClassName = '',
  emptyText = '暂无选项',
  menuZIndex = 80,
  'data-testid': dataTestId,
}: JcSelectProps) {
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const ignoreOutsideClickRef = useRef(false);
  const activeIndexRef = useRef(-1);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuStyle, setMenuStyle] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  const selected = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value],
  );

  const emitChange = useCallback(
    (next: string) => {
      if (next === value) return;
      onValueChange?.(next);
      onChange?.(next);
    },
    [onChange, onValueChange, value],
  );

  const measurePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return null;
    const rect = trigger.getBoundingClientRect();
    const estimatedHeight = Math.min(300, Math.max(120, options.length * 40 + 12));
    const next = computeSelectMenuPosition(
      {
        top: rect.top,
        left: rect.left,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      },
      estimatedHeight,
      { width: window.innerWidth, height: window.innerHeight },
    );
    return {
      top: next.top,
      left: next.left,
      width: next.width,
      maxHeight: next.maxHeight,
    };
  }, [options.length]);

  const close = useCallback(() => {
    setOpen(false);
    setActiveIndex(-1);
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    const selectedIndex = options.findIndex((opt) => opt.value === value && !opt.disabled);
    const nextIndex = selectedIndex >= 0 ? selectedIndex : moveActiveOptionIndex(options, -1, 1);
    activeIndexRef.current = nextIndex;
    setActiveIndex(nextIndex);
    const position = measurePosition();
    if (position) setMenuStyle(position);
    ignoreOutsideClickRef.current = true;
    setOpen(true);
  }, [disabled, measurePosition, options, value]);

  useEffect(() => {
    const clearIgnore = () => {
      ignoreOutsideClickRef.current = false;
    };
    window.addEventListener('pointerup', clearIgnore);
    window.addEventListener('mouseup', clearIgnore);
    return () => {
      window.removeEventListener('pointerup', clearIgnore);
      window.removeEventListener('mouseup', clearIgnore);
    };
  }, []);

  const toggle = () => {
    if (open) close();
    else openMenu();
  };

  const selectIndex = useCallback(
    (index: number) => {
      const option = options[index];
      if (!option || option.disabled) return;
      emitChange(option.value);
      close();
      triggerRef.current?.focus();
    },
    [close, emitChange, options],
  );

  useLayoutEffect(() => {
    if (!open) return;
    const position = measurePosition();
    if (position) setMenuStyle(position);
  }, [open, measurePosition, options]);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (ignoreOutsideClickRef.current) return;
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      close();
    };

    const onScroll = () => {
      const position = measurePosition();
      if (position) setMenuStyle(position);
    };

    const onReposition = () => {
      const position = measurePosition();
      if (position) setMenuStyle(position);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
        triggerRef.current?.focus();
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        const next = moveActiveOptionIndex(options, activeIndexRef.current, 1);
        activeIndexRef.current = next;
        setActiveIndex(next);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        const next = moveActiveOptionIndex(options, activeIndexRef.current, -1);
        activeIndexRef.current = next;
        setActiveIndex(next);
        return;
      }
      if (event.key === 'Home') {
        event.preventDefault();
        const next = moveActiveOptionIndex(options, -1, 1);
        activeIndexRef.current = next;
        setActiveIndex(next);
        return;
      }
      if (event.key === 'End') {
        event.preventDefault();
        const next = moveActiveOptionIndex(options, options.length, -1);
        activeIndexRef.current = next;
        setActiveIndex(next);
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const index =
          activeIndexRef.current >= 0
            ? activeIndexRef.current
            : moveActiveOptionIndex(options, -1, 1);
        if (index >= 0) selectIndex(index);
        return;
      }
      if (event.key === 'Tab') {
        close();
      }
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, close, measurePosition, options, selectIndex]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const optionEl = menuRef.current?.querySelector<HTMLElement>(`[data-option-index="${activeIndex}"]`);
    optionEl?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  const activeOptionId =
    open && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined;

  return (
    <div className={`jc-select relative inline-flex ${className}`} data-testid={dataTestId}>
      {name ? <input type="hidden" name={name} value={value} data-testid="jc-select-hidden" /> : null}
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-haspopup="listbox"
        aria-activedescendant={activeOptionId}
        aria-label={ariaLabel}
        disabled={disabled}
        data-testid="jc-select-trigger"
        data-state={open ? 'open' : 'closed'}
        className={`jc-select-trigger inline-flex h-11 w-full min-w-0 items-center justify-between gap-2 rounded-[10px] border px-3 text-left text-sm transition-colors ${
          open ? 'jc-select-trigger-open' : ''
        }`}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          ignoreOutsideClickRef.current = true;
          toggle();
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) openMenu();
            return;
          }
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            if (!open) {
              openMenu();
              return;
            }
            // When open, window capture handler already selects; do not reopen.
            event.stopPropagation();
          }
        }}
      >
        <span
          className={`min-w-0 flex-1 truncate ${selected ? 'text-[var(--select-text)]' : 'text-[var(--select-muted)]'}`}
          title={selected?.label}
        >
          {selected?.label ?? placeholder}
        </span>
        <ChevronIcon open={open} />
      </button>

      {open &&
        menuStyle &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            data-testid="jc-select-listbox"
            aria-label={ariaLabel ?? '选项列表'}
            className={`jc-select-menu ${menuClassName}`}
            style={{
              position: 'fixed',
              top: menuStyle.top,
              left: menuStyle.left,
              width: menuStyle.width,
              maxHeight: menuStyle.maxHeight,
              zIndex: menuZIndex,
            }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            {options.length === 0 ? (
              <div className="px-3 py-2 text-sm text-[var(--select-muted)]">{emptyText}</div>
            ) : (
              options.map((option, index) => {
                const selectedOption = option.value === value;
                const active = index === activeIndex;
                return (
                  <button
                    key={`${option.value}-${index}`}
                    id={`${listboxId}-option-${index}`}
                    type="button"
                    role="option"
                    data-option-index={index}
                    data-testid={`jc-select-option-${option.value === '' ? 'empty' : option.value}`}
                    aria-selected={selectedOption}
                    disabled={option.disabled}
                    title={option.label}
                    className={`jc-select-option ${selectedOption ? 'is-selected' : ''} ${active ? 'is-active' : ''}`}
                    onMouseEnter={() => setActiveIndex(index)}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return;
                      event.preventDefault();
                      event.stopPropagation();
                      selectIndex(index);
                    }}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    {selectedOption ? <CheckIcon /> : null}
                  </button>
                );
              })
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
