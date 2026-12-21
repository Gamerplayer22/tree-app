// Store images without recompressing them. Stream to disk where available.
import { Zip, ZipPassThrough, strToU8 } from 'fflate';
import { api } from './api.js';

export async function backup() {
  const name = `prairiescapes-backup-${new Date().toISOString().slice(0, 10)}.zip`;
  const handle = await window.showSaveFilePicker?.({ suggestedName: name });
  const records = await api.get('export');
  const output = await handle?.createWritable();
  const parts = [];
  let bytes = 0;
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    bytes += chunk.length;
    if (bytes > 4000000000) throw new Error('Archive too large for ZIP. Back up R2 separately.');
    if (!output && bytes > 128000000) throw new Error('Use desktop Chrome or Edge to save a large backup.');
    parts.push(chunk);
  });
  async function flush() {
    if (output) for (const part of parts.splice(0)) await output.write(part);
  }
  async function add(path, data) {
    const file = new ZipPassThrough(path);
    zip.add(file);
    file.push(data, true);
    await flush();
  }
  try {
    if (records.data.photos.length > 32000) throw new Error('Too many photos for ZIP. Back up R2 separately.');
    await add('records.json', strToU8(JSON.stringify(records)));
    for (const { id } of records.data.photos) {
      for (const size of ['f', 't']) {
        const res = await fetch(`/api/photo/${id}/${size}?v=2`, { cache: 'no-store' });
        const data = new Uint8Array(await res.arrayBuffer());
        if (!res.ok || !res.headers.get('content-type')?.startsWith('image/') || !data.length) {
          throw new Error(`Couldn’t download photo ${id}. Backup stopped.`);
        }
        await add(`${size}/${id}`, data);
      }
    }
    zip.end();
    await flush();
    if (output) {
      await output.close();
      return records;
    }
    const a = document.createElement('a');
    a.download = name;
    a.href = URL.createObjectURL(new Blob(parts, { type: 'application/zip' }));
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    return records;
  } catch (err) {
    await output?.abort().catch(() => {});
    throw err;
  }
}
