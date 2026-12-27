// POST /api/revolut-webhook — Revolut tells Halo about every payment, server to server.
// If the customer closes the page right after paying, this finishes the booking
// (or releases the hold), exactly as /api/pay-complete would have.
//
// GET /api/revolut-webhook?setup=1 — registers this address with Revolut (once per
// environment; safe to repeat). Never returns the signing secret.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { bookingEnabled } from '../lib/duffel.js';
import { revolut, revolutReady, revolutMode } from '../lib/revolut.js';
import { settle, validRid } from '../lib/settle.js';
import { storeReady } from '../lib/store.js';

const EVENTS = ['ORDER_AUTHORISED', 'ORDER_COMPLETED', 'ORDER_CANCELLED', 'ORDER_PAYMENT_DECLINED', 'ORDER_PAYMENT_FAILED', 'ORDER_FAILED'];
const PATH = '/api/revolut-webhook';

// The address Revolut should call. Vercel Authentication protects the site while it's
// private, so the automation-bypass secret goes in the address.
function hookUrl() {
  const base = (process.env.HALO_PUBLIC_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '')).replace(/\/+$/, '');
  if (!base) return '';
  const by = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  return base + PATH + (by ? `?x-vercel-protection-bypass=${encodeURIComponent(by)}` : '');
}
const noQuery = u => String(u || '').split('?')[0].replace(/\/+$/, '');
const listHooks = async () => { const r = await revolut('/api/webhooks'); return Array.isArray(r) ? r : (r.webhooks || r.data || []); };

let cachedSecrets = null;
async function signingSecrets() {
  if (process.env.REVOLUT_WEBHOOK_SECRET) return [process.env.REVOLUT_WEBHOOK_SECRET];
  if (cachedSecrets) return cachedSecrets;
  const mine = (await listHooks()).filter(h => noQuery(h.url) === noQuery(hookUrl()));
  const secrets = [];
  for (const h of mine) {
    const full = h.signing_secret ? h : await revolut(`/api/webhooks/${encodeURIComponent(h.id)}`);
    if (full.signing_secret) secrets.push(full.signing_secret);
  }
  if (secrets.length) cachedSecrets = secrets;
  return secrets;
}

async function rawBody(req) {
  if (typeof req.rawBody === 'string') return req.rawBody;
  if (req.readable && !req.readableEnded) {
    let raw = '';
    try { for await (const c of req) { raw += c; if (raw.length > 100000) break; } } catch {}
    if (raw) return raw;
  }
  if (typeof req.body === 'string') return req.body;
  return req.body ? JSON.stringify(req.body) : '';
}

function verify(raw, ts, header, secrets) {
  const given = String(header || '').split(',').map(s => s.trim()).filter(s => s.startsWith('v1='));
  if (!given.length || !secrets.length) return false;
  // Payloads are signed as sent; also try compact JSON in case a proxy re-serialised it.
  const bodies = [raw];
  try { const c = JSON.stringify(JSON.parse(raw)); if (c !== raw) bodies.push(c); } catch {}
  for (const secret of secrets) for (const b of bodies) {
    const want = Buffer.from('v1=' + createHmac('sha256', secret).update(`v1.${ts}.${b}`).digest('hex'));
    if (given.some(g => { const x = Buffer.from(g); return x.length === want.length && timingSafeEqual(x, want); })) return true;
  }
  return false;
}

export default async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const send = (code, obj) => res.status(code).json(obj);
  try {
    if (!revolutReady()) return send(503, { error: 'Payments are not set up.' });

    // ----- one-off setup -----
    if (req.method === 'GET') {
      const q = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
      const url = hookUrl();
      const hooks = await listHooks();
      const mine = hooks.filter(h => noQuery(h.url) === noQuery(url));
      const exact = mine.find(h => h.url === url);
      const status = { mode: revolutMode(), store: storeReady(), bypass: !!process.env.VERCEL_AUTOMATION_BYPASS_SECRET, address: noQuery(url), registered: !!exact, events: exact ? exact.events : [] };
      if (q.setup !== '1' || exact || !url) return send(200, status);
      for (const h of mine) await revolut(`/api/webhooks/${encodeURIComponent(h.id)}`, { method: 'DELETE' }).catch(() => {});
      const made = await revolut('/api/webhooks', { method: 'POST', body: { url, events: EVENTS } });
      cachedSecrets = null;
      return send(200, { ...status, registered: true, created: true, replaced: mine.length, events: made.events || EVENTS });
    }
    if (req.method !== 'POST') return send(405, { error: 'Method not allowed' });

    // ----- a notification from Revolut -----
    const raw = await rawBody(req);
    const ts = req.headers['revolut-request-timestamp'];
    if (!ts || Math.abs(Date.now() - Number(ts)) > 5 * 60 * 1000) return send(401, { error: 'Stale or missing timestamp' });
    let ok = verify(raw, ts, req.headers['revolut-signature'], await signingSecrets());
    if (!ok && cachedSecrets && !process.env.REVOLUT_WEBHOOK_SECRET) { cachedSecrets = null; ok = verify(raw, ts, req.headers['revolut-signature'], await signingSecrets()); }
    if (!ok) { console.error('Webhook: bad signature'); return send(401, { error: 'Bad signature' }); }

    let ev = {};
    try { ev = JSON.parse(raw); } catch { return send(400, { error: 'Bad JSON' }); }
    const event = String(ev.event || '');
    const rid = ev.order_id || (ev.data && (ev.data.order_id || ev.data.id)) || ev.id;
    console.log('Webhook', event, rid);
    if (!['ORDER_AUTHORISED', 'ORDER_COMPLETED'].includes(event) || !validRid(rid)) return send(200, { ignored: event });
    if (!bookingEnabled()) return send(200, { ignored: 'booking off' });

    try {
      const out = await settle(rid, { source: 'webhook', waitMs: 20000 });
      return send(200, { ok: true, ref: out.ref || null, skipped: out.skipped });
    } catch (e) {
      // A business outcome (declined, sold out, released) is final: don't ask Revolut to retry.
      if (e.status && e.status < 500 && !/^PROCESSING/.test(e.message)) return send(200, { ok: false, reason: e.message });
      console.error('Webhook: will retry', rid, e.message);
      return send(503, { error: 'Try again later' }); // Revolut retries
    }
  } catch (e) {
    console.error('Webhook error', e);
    return send(500, { error: 'Server error' });
  }
}
