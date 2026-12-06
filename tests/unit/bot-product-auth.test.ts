import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authenticateProductReader, botProductList } from '@/lib/bot-product-api';

afterEach(() => vi.unstubAllEnvs());

describe('product-reader authentication and query boundary', () => {
  it('fails closed when absent, weak, or malformed and never returns credentials', async () => {
    const token = randomBytes(32).toString('hex');
    vi.stubEnv('JC_BOT_PRODUCT_READER_TOKEN', token);
    for (const header of ['', `Bearer ${randomBytes(32).toString('hex')}`, `Basic ${token}`, `Bearer ${token},extra`]) {
      const response = authenticateProductReader(new Request('http://localhost', { headers: { Authorization: header } }));
      expect(response?.status).toBe(401);
      expect(await response?.text()).not.toContain(token);
      expect(response?.headers.get('Cache-Control')).toContain('no-store');
    }
    const request = new Request('http://localhost', { headers: { Authorization: `Bearer ${token}` } });
    expect(authenticateProductReader(request)).toBeNull();
    vi.stubEnv('JC_BOT_PRODUCT_READER_TOKEN', '');
    expect(authenticateProductReader(request)?.status).toBe(401);
    vi.stubEnv('JC_BOT_PRODUCT_READER_TOKEN', randomBytes(4).toString('hex'));
    expect(authenticateProductReader(request)?.status).toBe(401);
  });

  it('rejects invalid and unimplemented filters before accessing the database', () => {
    const token = randomBytes(32).toString('hex');
    vi.stubEnv('JC_BOT_PRODUCT_READER_TOKEN', token);
    for (const query of ['limit=0', 'limit=101', 'limit=1.2', 'offset=-1', 'offset=9007199254740992',
      'offset=1e2', 'limit=1&limit=2', 'edited=true', 'recent=true', 'sql=SELECT', 'limit=']) {
      const response = botProductList(new Request(`http://localhost?${query}`, { headers: { Authorization: `Bearer ${token}` } }));
      expect(response.status, query).toBe(400);
    }
  });
});
