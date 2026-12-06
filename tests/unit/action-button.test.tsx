/** @jsxImportSource react */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import ActionButton from '@/components/ActionButton';

describe('ActionButton', () => {
  it('renders loading spinner, loading text, and aria-busy', () => {
    const html = renderToStaticMarkup(
      <ActionButton loading loadingText="保存中…">
        保存
      </ActionButton>,
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('data-loading="true"');
    expect(html).toContain('保存中…');
    expect(html).toContain('action-spinner');
    expect(html).toContain('disabled');
  });

  it('renders success icon and success text', () => {
    const html = renderToStaticMarkup(
      <ActionButton success successText="已保存">
        保存
      </ActionButton>,
    );
    expect(html).toContain('data-success="true"');
    expect(html).toContain('已保存');
    expect(html).toContain('action-success-icon');
  });

  it('keeps idle label when not loading', () => {
    const html = renderToStaticMarkup(<ActionButton>确认</ActionButton>);
    expect(html).toContain('确认');
    expect(html).not.toContain('aria-busy');
  });
});

describe('duplicate submission guard pattern', () => {
  it('prevents overlapping runs via pending flag', async () => {
    let pending = false;
    const run = async (fn: () => Promise<string>) => {
      if (pending) return undefined;
      pending = true;
      try {
        return await fn();
      } finally {
        pending = false;
      }
    };

    const slow = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return 'ok';
    });

    const first = run(slow);
    const second = run(slow);
    await expect(first).resolves.toBe('ok');
    await expect(second).resolves.toBeUndefined();
    expect(slow).toHaveBeenCalledTimes(1);
  });
});
