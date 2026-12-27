// Tiny key-value store for payments in progress, so a held payment can still be
// booked (or released) if the customer closes the page. No database server needed.
//
// Backends, picked from the environment:
//   BLOB_READ_WRITE_TOKEN  -> a PRIVATE Vercel Blob store (production)
//   HALO_STORE_DIR         -> a folder on disk (self-hosting with server.js, and tests)
//   neither                -> off: Halo works as before, without the closed-page safeguard
//
// Everything is encrypted (AES-256-GCM) with HALO_DATA_KEY before it is stored,
// because pending payments include passenger names and dates of birth.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, stat, open } from 'node:fs/promises';
import { join } from 'node:path';

const backend = () => process.env.BLOB_READ_WRITE_TOKEN ? 'blob' : process.env.HALO_STORE_DIR ? 'file' : 'off';
export const storeReady = () => backend() !== 'off' && !!process.env.HALO_DATA_KEY;

const PREFIX = 'halo-payments/';
const safe = k => { if (!/^[a-z]+\/[A-Za-z0-9-]{8,64}$/.test(k)) throw new Error('Bad store key'); return PREFIX + k + '.bin'; };
const dataKey = () => createHash('sha256').update(String(process.env.HALO_DATA_KEY)).digest();

function seal(obj) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', dataKey(), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
function unseal(text) {
  const b = Buffer.from(String(text), 'base64');
  const d = createDecipheriv('aes-256-gcm', dataKey(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
}

// ---------- Vercel Blob ----------
let sdk;
const blob = async () => (sdk ||= await import('@vercel/blob'));
const notFound = e => /not.?found/i.test(String(e && (e.name + ' ' + e.message)));

async function blobHead(path) {
  const { head } = await blob();
  try { return await head(path); } catch (e) { if (notFound(e)) return null; throw e; }
}
async function blobGet(path) {
  const h = await blobHead(path);
  if (!h) return null;
  const res = await fetch(h.downloadUrl || h.url, { headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` }, cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Blob read failed (${res.status})`);
  return { text: await res.text(), etag: h.etag, at: new Date(h.uploadedAt).getTime() };
}
async function blobPut(path, text, { onlyIfNew = false, ifMatch } = {}) {
  const { put } = await blob();
  try {
    await put(path, text, {
      access: 'private', addRandomSuffix: false, contentType: 'application/octet-stream',
      allowOverwrite: !onlyIfNew, ...(ifMatch ? { ifMatch } : {}), cacheControlMaxAge: 60, ttlDays: 30,
    });
    return true;
  } catch (e) {
    // Someone else wrote it first (exists / precondition failed).
    if (onlyIfNew || ifMatch) { if (/exist|precondition|412|409/i.test(String(e && (e.name + ' ' + e.message)))) return false; }
    throw e;
  }
}

// ---------- folder on disk ----------
const fpath = p => join(process.env.HALO_STORE_DIR, p.replace(/\//g, '__'));
async function fileGet(path) {
  try {
    const f = fpath(path);
    const [text, s] = await Promise.all([readFile(f, 'utf8'), stat(f)]);
    return { text, etag: String(s.mtimeMs), at: s.mtimeMs };
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
async function filePut(path, text, { onlyIfNew = false, ifMatch } = {}) {
  await mkdir(process.env.HALO_STORE_DIR, { recursive: true });
  const f = fpath(path);
  if (onlyIfNew) {
    try { const h = await open(f, 'wx'); await h.writeFile(text); await h.close(); return true; }
    catch (e) { if (e.code === 'EEXIST') return false; throw e; }
  }
  if (ifMatch) { const cur = await fileGet(path); if (!cur || cur.etag !== ifMatch) return false; }
  await writeFile(f, text);
  return true;
}

// ---------- public API ----------
const rawGet = p => (backend() === 'blob' ? blobGet(p) : fileGet(p));
const rawPut = (p, t, o) => (backend() === 'blob' ? blobPut(p, t, o) : filePut(p, t, o));

export async function load(key) {
  if (!storeReady()) return null;
  const r = await rawGet(safe(key));
  if (!r) return null;
  try { return unseal(r.text); } catch { console.error('Store: could not decrypt', key); return null; }
}

export async function save(key, value) {
  if (!storeReady()) return false;
  return rawPut(safe(key), seal(value));
}

// Atomic "first one wins" claim, so the browser and Revolut's notification can
// never both book the same payment. A claim older than staleMs (a crashed attempt)
// can be taken over.
export async function claim(key, staleMs = 120000) {
  if (!storeReady()) return true; // no store: only the browser books, as before
  const path = safe(key);
  const mine = seal({ at: Date.now() });
  if (await rawPut(path, mine, { onlyIfNew: true })) return true;
  const cur = await rawGet(path);
  if (!cur) return rawPut(path, mine, { onlyIfNew: true });
  let at = cur.at;
  try { at = unseal(cur.text).at || at; } catch {}
  if (Date.now() - at < staleMs) return false;
  return rawPut(path, mine, { ifMatch: cur.etag });
}
