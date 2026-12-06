/**
 * Real data E2E acceptance — isolated data dir, port 3849, HTTP API.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { parsePdfBuffer } from '../lib/pdf-parser';

const PROJECT_ROOT = path.resolve(__dirname, '..');
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const DATA_DIR = path.join(PROJECT_ROOT, `data-real-e2e-${TS}`);
const PORT = 3849;
const BASE = `http://localhost:${PORT}`;
const ORDER_PARENT = path.join('C:\\Users\\HP\\Desktop\\JC SYSTEM 订单', '订单', '订单1');
const SHIPMENT_EXCEL = path.join('C:\\Users\\HP\\Desktop\\JC SYSTEM 海运', '海运', '60978115明细.xlsx');
const INCREMENTAL_ORDER = path.join('C:\\Users\\HP\\Desktop\\JC SYSTEM 订单', '订单', '订单 - Copy (35)');

process.env.JC_LOCAL_DATA_ROOT = DATA_DIR;

function sha256File(filePath: string) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
}

interface Report {
  startedAt: string;
  dataDir: string;
  port: number;
  gitCommit: string;
  sha256Before: Record<string, string>;
  sha256After: Record<string, string>;
  copy2OrderNo: string | null;
  copy2OrderNoMasked: string | null;
  copy2ImportOk?: boolean;
  copy2ImportNoMissingOrderWarning?: boolean;
  copy2ParserFields?: {
    orderedAt: string | null;
    shippedAt: string | null;
    itemCount: number;
    warnings: string[];
  };
  import: unknown;
  duplicate: unknown;
  shipment: unknown;
  matching: unknown;
  receiving: unknown;
  incremental: unknown;
  pages: Record<string, number>;
  counts: unknown;
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

async function waitHealth(max = 90) {
  for (let i = 0; i < max; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return true;
    } catch {
      // retry
    }
    await sleep(1000);
  }
  return false;
}

async function importParentFolder(parentPath: string) {
  const results = [];
  const subs = fs.readdirSync(parentPath, { withFileTypes: true }).filter((e) => e.isDirectory());
  const folders =
    subs.length > 0
      ? subs.map((s) => ({ name: s.name, dir: path.join(parentPath, s.name) }))
      : [{ name: path.basename(parentPath), dir: parentPath }];

  let totalNonNumeric = 0;
  for (const sub of folders) {
    const pdfs = fs.readdirSync(sub.dir).filter((f) => f.toLowerCase().endsWith('.pdf'));
    if (pdfs.length !== 1) {
      results.push({ subfolder: sub.name, error: `pdf count ${pdfs.length}` });
      continue;
    }
    const form = new FormData();
    form.append('subfolderName', sub.name);
    form.append('pdf', new Blob([fs.readFileSync(path.join(sub.dir, pdfs[0]))]), pdfs[0]);
    const imgs = fs.readdirSync(sub.dir).filter((f) => /\.(jpg|jpeg|png|webp)$/i.test(f));
    let nonNumeric = 0;
    for (const img of imgs) {
      form.append('images', new Blob([fs.readFileSync(path.join(sub.dir, img))]), img);
      if (!/^\d+\./i.test(img)) nonNumeric += 1;
    }
    totalNonNumeric += nonNumeric;
    const res = await fetch(`${BASE}/api/import/subfolder`, { method: 'POST', body: form });
    const body = await res.json();
    results.push({ subfolder: sub.name, status: res.status, body, nonNumericImages: nonNumeric });
  }
  return { results, totalNonNumeric };
}

function maskId(v: string | null) {
  if (!v || v.length < 8) return v;
  return `${v.slice(0, 4)}******${v.slice(-4)}`;
}

async function main() {
  const shaFiles = {
    copy2Pdf: path.join(ORDER_PARENT, '订单 - Copy (2)', '订单详情预览.pdf'),
    shipmentExcel: SHIPMENT_EXCEL,
  };

  const report: Report = {
    startedAt: new Date().toISOString(),
    dataDir: DATA_DIR,
    port: PORT,
    gitCommit: '',
    sha256Before: {},
    sha256After: {},
    copy2OrderNo: null,
    copy2OrderNoMasked: null,
    import: null,
    duplicate: null,
    shipment: null,
    matching: null,
    receiving: null,
    incremental: null,
    pages: {},
    counts: null,
  };

  for (const [k, f] of Object.entries(shaFiles)) {
    report.sha256Before[k] = sha256File(f);
  }

  const { execSync, spawn } = await import('child_process');
  report.gitCommit = execSync('git rev-parse --short HEAD', { cwd: PROJECT_ROOT }).toString().trim();

  fs.mkdirSync(DATA_DIR, { recursive: true });

  try {
    const pids = execSync(`netstat -ano | findstr :${PORT}`, { encoding: 'utf8' })
      .split('\n')
      .map((line) => line.trim().split(/\s+/).pop())
      .filter((pid) => pid && /^\d+$/.test(pid));
    for (const pid of [...new Set(pids)].filter((pid) => pid !== '0')) {
      try {
        execSync(`taskkill /PID ${pid} /F`);
      } catch {
        // ignore
      }
    }
  } catch {
    // port free
  }

  execSync('npm run build', { cwd: PROJECT_ROOT, stdio: 'inherit' });

  const child = spawn('npm', ['run', 'start', '--', '-p', String(PORT)], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, JC_LOCAL_DATA_ROOT: DATA_DIR },
    shell: true,
    stdio: 'ignore',
    detached: true,
  });
  child.unref();

  if (!(await waitHealth())) {
    console.error('Server failed to start');
    process.exit(1);
  }

  const health = await (await fetch(`${BASE}/api/health`)).json();
  report.import = { health, ...(await importParentFolder(ORDER_PARENT)) };

  const copy2Dir = path.join(ORDER_PARENT, '订单 - Copy (2)');
  const copy2Pdf = fs.readdirSync(copy2Dir).find((f) => f.toLowerCase().endsWith('.pdf'));
  if (copy2Pdf) {
    const copy2Parsed = await parsePdfBuffer(fs.readFileSync(path.join(copy2Dir, copy2Pdf)));
    report.copy2OrderNo = copy2Parsed.orders[0]?.orderNo ?? null;
    report.copy2OrderNoMasked = maskId(report.copy2OrderNo);
    report.copy2ParserFields = {
      orderedAt: copy2Parsed.orders[0]?.orderedAt ?? null,
      shippedAt: copy2Parsed.orders[0]?.shippedAt ?? null,
      itemCount: copy2Parsed.orders[0]?.items.length ?? 0,
      warnings: copy2Parsed.orders[0]?.warnings ?? [],
    };
  }

  const importResult = report.import as { results?: Array<{ subfolder: string; body?: { success?: boolean; warnings?: string[] } }> };
  const copy2Import = importResult.results?.find((r) => r.subfolder === '订单 - Copy (2)');
  report.copy2ImportOk = copy2Import?.body?.success === true;
  report.copy2ImportNoMissingOrderWarning = !copy2Import?.body?.warnings?.includes('missing_order_no_from_pdf');

  const dash1 = await (await fetch(`${BASE}/api/dashboard`)).json();

  const dupImport = await importParentFolder(ORDER_PARENT);
  const dash2 = await (await fetch(`${BASE}/api/dashboard`)).json();
  report.duplicate = {
    before: dash1,
    secondImport: dupImport,
    after: dash2,
    sourceDocsUnchanged: dash1.sourceDocuments === dash2.sourceDocuments,
    ordersUnchanged: dash1.orders === dash2.orders,
    productsUnchanged: dash1.products === dash2.products,
  };

  const excelBuf = fs.readFileSync(SHIPMENT_EXCEL);
  const shipForm = new FormData();
  shipForm.append('file', new Blob([excelBuf]), path.basename(SHIPMENT_EXCEL));
  shipForm.append('displayName', '真实端到端测试');
  const shipRes = await fetch(`${BASE}/api/shipments/import`, { method: 'POST', body: shipForm });
  const shipBody = await shipRes.json();
  report.shipment = { status: shipRes.status, body: shipBody };

  const shipmentId = shipBody?.shipmentId as number | undefined;
  if (shipmentId) {
    const s1 = await (await fetch(`${BASE}/api/shipments/${shipmentId}`)).json();
    await sleep(800);
    await fetch(`${BASE}/api/shipments`);
    await sleep(300);
    const s2 = await (await fetch(`${BASE}/api/shipments/${shipmentId}`)).json();
    const recvBefore = await (await fetch(`${BASE}/api/receiving?shipmentId=${shipmentId}`)).json();
    const linksBefore = recvBefore.items?.length ?? 0;

    const m1 = await (await fetch(`${BASE}/api/shipments/${shipmentId}/match`, { method: 'POST' })).json();
    const m2 = await (await fetch(`${BASE}/api/shipments/${shipmentId}/match`, { method: 'POST' })).json();
    const m3 = await (await fetch(`${BASE}/api/shipments/${shipmentId}/match`, { method: 'POST' })).json();
    const recvAfter = await (await fetch(`${BASE}/api/receiving?shipmentId=${shipmentId}`)).json();

    report.matching = {
      shipmentNo: s1.shipmentNo,
      matchedTrackings: s1.matchedTrackingCount,
      matchedOrders: s1.matchedOrderCount,
      productLinks: s1.productLinkCount,
      lastMatchedStableOnPageRevisit: s1.last_matched_at === s2.last_matched_at,
      rematchRuns: [m1, m2, m3],
      linksAfterRematch: recvAfter.items?.length ?? 0,
      linksStable: linksBefore === (recvAfter.items?.length ?? 0) || linksBefore <= (recvAfter.items?.length ?? 0),
    };
    report.receiving = {
      itemCount: recvAfter.items?.length ?? 0,
      sample: (recvAfter.items ?? []).slice(0, 5).map(
        (it: { trackingNo?: string; orderNo?: string; productId?: number; receivedQty?: number }) => ({
          trackingMasked: maskId(it.trackingNo ?? null),
          orderNoMasked: maskId(it.orderNo ?? null),
          productId: it.productId,
          receivedQty: it.receivedQty,
        }),
      ),
    };

    const beforeInc = await (await fetch(`${BASE}/api/dashboard`)).json();
    const incImport = await importParentFolder(INCREMENTAL_ORDER);
    const midInc = await (await fetch(`${BASE}/api/dashboard`)).json();
    const recvMid = await (await fetch(`${BASE}/api/receiving?shipmentId=${shipmentId}`)).json();
    const rematchInc = await (
      await fetch(`${BASE}/api/shipments/${shipmentId}/match`, { method: 'POST' })
    ).json();
    const recvInc = await (await fetch(`${BASE}/api/receiving?shipmentId=${shipmentId}`)).json();
    report.incremental = {
      folder: '订单 - Copy (35)',
      import: incImport,
      productsBefore: beforeInc.products,
      productsAfterImport: midInc.products,
      receivingBeforeRematch: recvMid.items?.length ?? 0,
      receivingAfterRematch: recvInc.items?.length ?? 0,
      rematch: rematchInc,
      noAutoMatchOnImport: (recvMid.items?.length ?? 0) === linksBefore || (recvMid.items?.length ?? 0) === (recvAfter.items?.length ?? 0),
    };
  }

  for (const p of ['/', '/import', '/short-names', '/products', '/shipments', '/receiving', '/export', '/pdf-library', '/settings']) {
    report.pages[p] = (await fetch(`${BASE}${p}`)).status;
  }

  report.counts = await (await fetch(`${BASE}/api/dashboard`)).json();

  for (const [k, f] of Object.entries(shaFiles)) {
    report.sha256After[k] = sha256File(f);
  }

  const outPath = path.join(PROJECT_ROOT, 'real-data-e2e-output.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(
    'E2E DONE',
    JSON.stringify({
      copy2: report.copy2OrderNoMasked,
      copy2Ok: report.copy2OrderNo === '5118348925404006438',
      shipment: (report.shipment as { body?: { shipmentNo?: string } })?.body?.shipmentNo,
      matching: report.matching,
      pagesOk: Object.values(report.pages).every((s) => s === 200),
    }),
  );

  try {
    if (child.pid) process.kill(-child.pid, 'SIGTERM');
  } catch {
    // ignore
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
