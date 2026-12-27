// Minimal Revolut Merchant API client. No dependencies.
// Env: REVOLUT_SECRET_KEY (secret API key), REVOLUT_ENV ("sandbox" or "prod", default sandbox),
//      HALO_FEE (optional fixed booking fee per order, in the fare's currency, e.g. "4.99").
import { httpError } from './duffel.js';

const key = () => String(process.env.REVOLUT_SECRET_KEY || '').trim().replace(/^Bearer\s+/i, '');
export const revolutReady = () => !!key();
// What kind of key is saved, judged from its prefix only (never exposes the key).
export const keyKind = () => {
  const k = key().toLowerCase();
  if (!k) return 'none';
  if (k.startsWith('pk_') || k.includes('_pk_')) return 'public';
  if (/prod|live/.test(k.slice(0, 16))) return 'prod';
  if (/sandbox|test/.test(k.slice(0, 20))) return 'sandbox';
  return 'unknown';
};
export const revolutMode = () => (process.env.REVOLUT_ENV === 'prod' ? 'prod' : 'sandbox');
const base = () => process.env.REVOLUT_API_BASE ||
  (revolutMode() === 'prod' ? 'https://merchant.revolut.com' : 'https://sandbox-merchant.revolut.com');

// Halo's fee for an order: HALO_FEE (fixed) + HALO_FEE_PERCENT % of the fare, rounded to pence.
// Only charged when Revolut payments are on (the Duffel Cards route can't add a fee).
// The fee is folded into every price customers see (UK law bans hidden or "drip" fees).
const num = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
export const feeConfig = () => ({ fixed: num(process.env.HALO_FEE), percent: num(process.env.HALO_FEE_PERCENT) });
export const haloFee = (fare = 0) => {
  if (!revolutReady()) return 0;
  const { fixed, percent } = feeConfig();
  return Math.round((fixed + (percent / 100) * Number(fare || 0)) * 100) / 100;
};
// Adds the fee to an offer from mapOffer(): keeps the airline fare in `fare`, all-in price in `total`.
export const withFee = o => { const fare = o.total, fee = haloFee(fare); return { ...o, fare, fee, total: Math.round((fare + fee) * 100) / 100 }; };
export const minor = n => Math.round(Number(n) * 100);

export async function revolut(path, { method = 'GET', body, timeoutMs = 15000 } = {}) {
  if (!revolutReady()) throw httpError(503, 'Payments are not set up yet.');
  const kind = keyKind();
  if (kind === 'public') throw httpError(503, 'Payments are misconfigured: the public key was saved instead of the secret key.');
  if (kind === 'prod' && revolutMode() !== 'prod') throw httpError(503, 'Payments are misconfigured: a live Revolut key is saved while Halo is in test mode. Use the sandbox key.');
  if (kind === 'sandbox' && revolutMode() === 'prod') throw httpError(503, 'Payments are misconfigured: a sandbox Revolut key is saved while Halo is in live mode.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(base() + path, {
      method,
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${key()}`,
        'Revolut-Api-Version': process.env.REVOLUT_API_VERSION || '2026-10-06',
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw httpError(504, 'Could not reach the payment provider. Try again.');
  } finally {
    clearTimeout(timer);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('Revolut error', res.status, method, path, JSON.stringify(json).slice(0, 300));
    if (res.status === 401) throw httpError(503, `Payments are misconfigured: Revolut did not accept the ${revolutMode()} key (Authentication failed).`);
    if (res.status === 403) throw httpError(503, 'Payments are misconfigured: the Revolut key lacks permission for orders. Give it Read and Write for orders and refunds.');
    throw httpError(res.status >= 500 ? 502 : 400, 'The payment provider refused the request.');
  }
  return json;
}

// Full refund of a paid Revolut order. Returns true on success; never throws.
export async function refundAll(order, reason) {
  try {
    await revolut(`/api/orders/${encodeURIComponent(order.id)}/refund`, {
      method: 'POST',
      body: { amount: order.amount, currency: order.currency, description: String(reason || 'Booking could not be completed').slice(0, 100) },
    });
    return true;
  } catch (e) {
    console.error('REFUND FAILED — refund manually in Revolut Business', order.id, e.message);
    return false;
  }
}

// Take the held money (after the booking is confirmed). Returns true on success; never throws.
export async function capture(order) {
  try {
    await revolut(`/api/orders/${encodeURIComponent(order.id)}/capture`, { method: 'POST', body: { amount: order.amount } });
    return true;
  } catch (e) {
    console.error('CAPTURE FAILED — capture manually in Revolut Business', order.id, e.message);
    return false;
  }
}

// Release a hold without charging. Returns true on success; never throws.
export async function cancelHold(order) {
  try {
    await revolut(`/api/orders/${encodeURIComponent(order.id)}/cancel`, { method: 'POST' });
    return true;
  } catch (e) {
    console.error('CANCEL FAILED — cancel manually in Revolut Business', order.id, e.message);
    return false;
  }
}
