import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const EXTENSION_BY_CONTENT_TYPE = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
]);

function extensionFromUrl(url) {
  try {
    const extension = path.extname(new URL(url).pathname).toLowerCase();
    return extension && extension.length <= 6 ? extension : '';
  } catch {
    return '';
  }
}
export async function backupImage(imageUrl, backupDirectory, productCode) {
  if (!imageUrl) return { backupPath: '', warning: '编辑页没有可备份的现有主图 URL' };
  try {
    const response = await fetch(imageUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'user-agent': 'JC-Hotsnet-Image-Uploader/Phase1' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const contentType = response.headers.get('content-type')?.split(';')[0].trim() ?? '';
    const extension =
      EXTENSION_BY_CONTENT_TYPE.get(contentType) || extensionFromUrl(imageUrl) || '.img';
    await mkdir(backupDirectory, { recursive: true });
    const backupPath = path.join(backupDirectory, `${productCode}-before${extension}`);
    await writeFile(backupPath, Buffer.from(await response.arrayBuffer()));
    return { backupPath, warning: '' };
  } catch (error) {
    return { backupPath: '', warning: `原主图备份失败：${error.message}` };
  }
}
