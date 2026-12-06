import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { botProductList } from '../lib/bot-product-api';

/** Local API-handler preview: no server, persistent credential, or DB startup. */
async function main() {
  const { values } = parseArgs({ options: {
    limit: { type: 'string', default: '5' },
    offset: { type: 'string', default: '0' },
    learning: { type: 'boolean', default: false },
  } });
  const previousToken = process.env.JC_BOT_PRODUCT_READER_TOKEN;
  try {
    const token = randomBytes(32).toString('hex');
    process.env.JC_BOT_PRODUCT_READER_TOKEN = token;
    const query = new URLSearchParams({ limit: values.limit!, offset: values.offset! });
    const response = botProductList(new Request(`http://localhost/api/bot/v1/products?${query}`, {
      headers: { Authorization: `Bearer ${token}` },
    }), values.learning);
    console.log(JSON.stringify(await response.json(), null, 2));
    if (!response.ok) process.exitCode = 1;
  } finally {
    if (previousToken === undefined) delete process.env.JC_BOT_PRODUCT_READER_TOKEN;
    else process.env.JC_BOT_PRODUCT_READER_TOKEN = previousToken;
  }
}

main().catch(() => {
  console.error('Local product preview failed; use --limit 1..100, --offset 0..N and optional --learning.');
  process.exitCode = 1;
});
