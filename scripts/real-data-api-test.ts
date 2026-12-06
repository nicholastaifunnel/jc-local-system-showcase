/**
 * HTTP API real-data import test — uses same routes as UI.
 * Prerequisite: server running with JC_LOCAL_DATA_ROOT=data-real-test-api on port 3848
 */
import fs from 'fs';
import path from 'path';

const BASE = process.env.TEST_BASE_URL ?? 'http://localhost:3848';
const ORDER_ROOT = 'C:\\Users\\HP\\Desktop\\JC SYSTEM 订单\\订单\\订单1';
const SHIPMENT_FILE = 'C:\\Users\\HP\\Desktop\\JC SYSTEM 海运\\海运第1\\60979853明细.xlsx';

async function main() {
  const health = await fetch(`${BASE}/api/health`);
  console.log('health', health.status, await health.json());

  const subs = fs.readdirSync(ORDER_ROOT, { withFileTypes: true }).filter((e) => e.isDirectory());
  const importResults = [];

  for (const sub of subs) {
    const dir = path.join(ORDER_ROOT, sub.name);
    const pdfs = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.pdf'));
    if (pdfs.length !== 1) {
      importResults.push({ subfolder: sub.name, error: `pdf count ${pdfs.length}` });
      continue;
    }
    const form = new FormData();
    form.append('subfolderName', sub.name);
    const pdfBuf = fs.readFileSync(path.join(dir, pdfs[0]));
    form.append('pdf', new Blob([pdfBuf]), pdfs[0]);
    for (const img of fs.readdirSync(dir).filter((f) => /\.(jpg|jpeg|png|webp)$/i.test(f))) {
      const buf = fs.readFileSync(path.join(dir, img));
      form.append('images', new Blob([buf]), img);
    }
    const res = await fetch(`${BASE}/api/import/subfolder`, { method: 'POST', body: form });
    importResults.push({ subfolder: sub.name, status: res.status, body: await res.json() });
  }

  const excelBuf = fs.readFileSync(SHIPMENT_FILE);
  const shipForm = new FormData();
  shipForm.append('file', new Blob([excelBuf]), '60979853明细.xlsx');
  shipForm.append('displayName', '真实资料测试第1批');
  const shipRes = await fetch(`${BASE}/api/shipments/import`, { method: 'POST', body: shipForm });
  const shipBody = await shipRes.json();

  const dash = await fetch(`${BASE}/api/dashboard`);
  const products = await fetch(`${BASE}/api/products?filter=pool`);
  const shortNames = await fetch(`${BASE}/api/short-names`);

  const report = {
    importResults,
    shipment: { status: shipRes.status, body: shipBody },
    dashboard: await dash.json(),
    productPoolCount: (await products.json()).items?.length,
    shortNamesPending: (await shortNames.json()).items?.length,
  };

  fs.writeFileSync(path.join(__dirname, '..', 'real-data-api-test-output.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
