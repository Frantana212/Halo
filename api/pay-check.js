import { handler } from '../lib/duffel.js';

// TEMPORARY diagnostic: which Revolut host/version accepts the saved key?
// Makes a harmless read-only call (list 1 order) and returns only status codes.
// Never returns the key. Remove once payments work.
export default handler(['GET'], async () => {
  const key = String(process.env.REVOLUT_SECRET_KEY || '').trim().replace(/^Bearer\s+/i, '');
  if (!key) return { key: 'none' };
  const prefix = (key.match(/^[a-z]+_[a-z]+_[a-z]+/i) || key.match(/^[a-z]+_[a-z]+/i) || [''])[0].slice(0, 14);
  const hosts = { sandbox: 'https://sandbox-merchant.revolut.com', prod: 'https://merchant.revolut.com' };
  const versions = ['2026-10-06', '2024-09-01', '2023-09-01', null];
  const out = [];
  for (const [env, base] of Object.entries(hosts)) {
    for (const v of versions) {
      try {
        const r = await fetch(`${base}/api/orders?limit=1`, {
          headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(v ? { 'Revolut-Api-Version': v } : {}) },
        });
        const j = await r.json().catch(() => ({}));
        out.push({ env, version: v || 'none', status: r.status, code: j.code || null, message: String(j.message || '').slice(0, 80) });
      } catch (e) {
        out.push({ env, version: v || 'none', status: 'network-error' });
      }
    }
  }
  let recent = null;
  try {
    const r = await fetch('https://sandbox-merchant.revolut.com/api/orders?limit=3', { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'Revolut-Api-Version': '2026-10-06' } });
    const j = await r.json().catch(() => null);
    const list = Array.isArray(j) ? j : (j && (j.orders || j.items || j.data)) || [];
    recent = list.slice(0, 3).map(o => ({ id: o.id, state: o.state, amount: o.amount, currency: o.currency, created_at: o.created_at, updated_at: o.updated_at, offer: o.metadata && o.metadata.offer_id }));
  } catch (e) { recent = 'error'; }
  return { recent, keyPrefix: prefix, keyLength: key.length, hasWhitespaceInside: /\s/.test(key), results: out };
});
