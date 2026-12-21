// Reads a backup saved by backup.js: the ZIP with photos, or the records-only JSON.
// Only the parts needed are read from disk, and each is checked against the ZIP's own checksum,
// so a half-downloaded or damaged file is refused before anything is sent.
const DAMAGED = 'This file is damaged or incomplete. Try another copy of the backup. Nothing was changed.';
const NOT_OURS = 'This isn’t a backup from this app. Choose a ZIP or JSON saved in Settings, Import and backup.';
const damaged = () => new Error(DAMAGED);

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const slice = async (file, from, to) => new DataView(await file.slice(from, to).arrayBuffer());

// The list at the end of a ZIP: name → where it is. A cut-off file has no such list.
async function contents(file) {
  const from = Math.max(0, file.size - 65557);
  const tail = await slice(file, from, file.size);
  let at = tail.byteLength - 22;
  while (at >= 0 && tail.getUint32(at, true) !== 0x06054b50) at--;
  if (at < 0) throw damaged();
  const [count, size, start] = [tail.getUint16(at + 10, true), tail.getUint32(at + 12, true), tail.getUint32(at + 16, true)];
  if (start + size > file.size || count === 0xffff) throw damaged();
  const list = await slice(file, start, start + size);
  const entries = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > list.byteLength || list.getUint32(p, true) !== 0x02014b50) throw damaged();
    const [nameLength, extra, comment] = [28, 30, 32].map((o) => list.getUint16(p + o, true));
    const name = new TextDecoder().decode(new Uint8Array(list.buffer, p + 46, nameLength));
    entries.set(name, {
      method: list.getUint16(p + 10, true), crc: list.getUint32(p + 16, true),
      packed: list.getUint32(p + 20, true), size: list.getUint32(p + 24, true), at: list.getUint32(p + 42, true),
    });
    p += 46 + nameLength + extra + comment;
  }
  return entries;
}

async function unpack(file, entry, max) {
  if (!entry || entry.size > max) throw damaged();
  const head = await slice(file, entry.at, entry.at + 30);
  if (head.byteLength < 30 || head.getUint32(0, true) !== 0x04034b50) throw damaged();
  const from = entry.at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  let part = file.slice(from, from + entry.packed);
  // Our ZIPs aren't compressed, but one that was unpacked and zipped again is.
  if (entry.method === 8) part = await new Response(part.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob().catch(() => { throw damaged(); });
  else if (entry.method !== 0) throw damaged();
  const bytes = new Uint8Array(await part.arrayBuffer());
  if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw damaged();
  return bytes;
}

function parse(text) {
  let records;
  try { records = JSON.parse(text); } catch { throw damaged(); }
  if (records?.app !== 'tree-app') throw new Error(NOT_OURS);
  return records;
}

// { records, photo(id) → { f, t } } ; photo() throws if that picture isn't in the file, whole.
export async function openBackup(file) {
  const start = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const none = async () => { throw new Error('This backup has records only, and some of its photos aren’t in the app anymore. Use the ZIP with photos instead. Nothing was changed.'); };
  if (start[0] !== 0x50 || start[1] !== 0x4b) {
    if (start[0] !== 0x7b) throw new Error(NOT_OURS);
    if (file.size > 24e6) throw new Error('This backup is too big to restore here.');
    return { records: parse(await file.text()), photo: none };
  }
  const entries = await contents(file);
  // Safari and Finder unpack a ZIP into a folder; zipped again, everything sits inside that folder.
  if (!entries.has('records.json')) {
    const inside = [...entries.keys()].filter((n) => /^[^/]+\/records\.json$/.test(n) && !n.startsWith('__MACOSX/'));
    if (inside.length !== 1) throw new Error(NOT_OURS);
    const folder = inside[0].slice(0, -'records.json'.length);
    for (const [name, entry] of [...entries]) if (name.startsWith(folder)) entries.set(name.slice(folder.length), entry);
  }
  if (entries.get('records.json').size > 24e6) throw new Error('This backup is too big to restore here.');
  return {
    records: parse(new TextDecoder().decode(await unpack(file, entries.get('records.json'), 24e6))),
    photo: async (id) => ({ f: await unpack(file, entries.get(`f/${id}`), 4e6), t: await unpack(file, entries.get(`t/${id}`), 4e5) }),
  };
}
