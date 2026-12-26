// Minimal Revolut Merchant API client. No dependencies.
// Env: REVOLUT_SECRET_KEY (secret API key), REVOLUT_ENV ("sandbox" or "prod", default sandbox),
//      HALO_FEE (optional fixed booking fee per order, in the fare's currency, e.g. "4.99").
import { httpError } from './duffel.js';

export const revolutReady = () => !!process.env.REVOLUT_SECRET_KEY;
export const revolutMode = () => (process.env.REVOLUT_ENV === 'prod' ? 'prod' : 'sandbox');
const base = () => process.env.REVOLUT_API_BASE ||
  (revolutMode() === 'prod' ? 'https://merchant.revolut.com' : 'https://sandbox-merchant.revolut.com');

export const haloFee = () => {
  const f = Number(process.env.HALO_FEE || 0);
  return Number.isFinite(f) && f > 0 ? Math.round(f * 100) / 100 : 0;
};
export const minor = n => Math.round(Number(n) * 100);

export async function revolut(path, { method = 'GET', body, timeoutMs = 15000 } = {}) {
  if (!revolutReady()) throw httpError(503, 'Payments are not set up yet.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(base() + path, {
      method,
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${process.env.REVOLUT_SECRET_KEY}`,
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
