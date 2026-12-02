// Minimal Duffel API client + helpers shared by every endpoint. No dependencies.
const BASE = process.env.DUFFEL_API_BASE || 'https://api.duffel.com';

export function token() {
  const t = process.env.DUFFEL_ACCESS_TOKEN || '';
  if (!t) throw httpError(503, 'Server is missing DUFFEL_ACCESS_TOKEN.');
  return t;
}

export function mode() {
  const t = process.env.DUFFEL_ACCESS_TOKEN || '';
  if (!t) return 'off';
  return t.startsWith('duffel_test') ? 'test' : 'live';
}

// Real bookings are only allowed in test mode, or in live mode once you have
// wired up taking payment from the customer and set ALLOW_LIVE_BOOKINGS=true.
export function bookingEnabled() {
  const m = mode();
  return m === 'test' || (m === 'live' && process.env.ALLOW_LIVE_BOOKINGS === 'true');
}

export function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

export async function duffel(path, { method = 'GET', body, timeoutMs = 30000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${token()}`,
        'Duffel-Version': 'v2',
        Accept: 'application/json',
        'Accept-Encoding': 'gzip',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify({ data: body }) : undefined,
    });
  } catch (e) {
    if (e.status) throw e;
    throw httpError(504, e.name === 'AbortError' ? 'Airlines took too long to answer. Try again.' : 'Could not reach Duffel.');
  } finally {
    clearTimeout(timer);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (json.errors && json.errors[0]) || {};
    const status = res.status === 429 ? 429 : res.status >= 500 ? 502 : 400;
    throw httpError(status, err.message || err.title || `Duffel error ${res.status}`);
  }
  return json.data;
}

// ---------- request handling helpers ----------
export function handler(methods, fn) {
  return async (req, res) => {
    const origin = process.env.ALLOWED_ORIGIN;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    }
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (!methods.includes(req.method)) return res.status(405).json({ error: 'Method not allowed' });
    try {
      const out = await fn(req);
      res.status(200).json(out);
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      res.status(status).json({ error: status === 500 ? 'Something went wrong on the server.' : e.message });
    }
  };
}

export function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch { throw httpError(400, 'Invalid JSON body.'); }
}

// ---------- validation ----------
const CABINS = { Economy: 'economy', Premium: 'premium_economy', Business: 'business', First: 'first' };
const IATA = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parseSearch(b) {
  const slices = Array.isArray(b.slices) ? b.slices : [];
  if (slices.length < 1 || slices.length > 5) throw httpError(400, 'Between 1 and 5 flights per search.');
  const today = new Date().toISOString().slice(0, 10);
  const clean = slices.map((s, i) => {
    const f = String(s.f || '').toUpperCase(), t = String(s.t || '').toUpperCase(), d = String(s.date || '');
    if (!IATA.test(f) || !IATA.test(t)) throw httpError(400, `Flight ${i + 1}: use 3-letter airport or city codes.`);
    if (f === t) throw httpError(400, `Flight ${i + 1}: origin and destination are the same.`);
    if (!DATE.test(d) || d < today) throw httpError(400, `Flight ${i + 1}: pick a date from today onwards.`);
    return { f, t, date: d };
  });
  const adults = Math.trunc(Number(b.adults));
  const children = Array.isArray(b.children) ? b.children.map(Number) : [];
  if (!(adults >= 1)) throw httpError(400, 'At least one adult must travel.');
  if (adults + children.length > 9) throw httpError(400, 'Up to 9 travellers per booking.');
  if (children.some(a => !Number.isInteger(a) || a < 2 || a > 17)) throw httpError(400, 'Child ages must be 2–17.');
  const cabin = CABINS[b.cabin];
  if (!cabin) throw httpError(400, 'Unknown cabin.');
  return { slices: clean, adults, children, cabin };
}

export function offerRequestBody(q) {
  return {
    slices: q.slices.map(s => ({ origin: s.f, destination: s.t, departure_date: s.date })),
    passengers: [
      ...Array.from({ length: q.adults }, () => ({ type: 'adult' })),
      ...q.children.map(age => ({ age })),
    ],
    cabin_class: q.cabin,
  };
}

// ---------- mapping Duffel offers to Halo's shape ----------
function minutes(iso) {
  const m = /P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(iso || '');
  return m ? (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}
function place(p) {
  if (!p) return null;
  return {
    code: p.iata_code,
    city: p.city_name || (p.city && p.city.name) || p.name,
    country: p.iata_country_code || '',
    lat: p.latitude ?? null,
    lon: p.longitude ?? null,
  };
}

export function mapOffer(o) {
  const places = {};
  const slices = (o.slices || []).map(s => {
    const segs = s.segments || [];
    const first = segs[0] || {}, last = segs[segs.length - 1] || {};
    for (const p of [s.origin, s.destination, ...segs.flatMap(g => [g.origin, g.destination])]) {
      const pl = place(p); if (pl && pl.code) places[pl.code] = pl;
    }
    const depDate = (first.departing_at || '').slice(0, 10), arrDate = (last.arriving_at || '').slice(0, 10);
    const off = depDate && arrDate ? Math.round((Date.parse(arrDate) - Date.parse(depDate)) / 864e5) : 0;
    const hm = t => { const x = (t || '').slice(11, 16).split(':'); return (+x[0] || 0) * 60 + (+x[1] || 0); };
    const bag = (first.passengers || []).every(p => (p.baggages || []).some(b => b.type === 'checked' && b.quantity > 0));
    return {
      f: s.origin && s.origin.iata_code,
      t: s.destination && s.destination.iata_code,
      date: depDate,
      dep: hm(first.departing_at),
      arr: hm(last.arriving_at),
      off,
      m: minutes(s.duration),
      s: Math.max(0, segs.length - 1),
      via: segs.slice(0, -1).map(g => g.destination && g.destination.iata_code),
      carriers: [...new Set(segs.map(g => g.marketing_carrier && g.marketing_carrier.name).filter(Boolean))],
      flights: segs.map(g => `${(g.marketing_carrier && g.marketing_carrier.iata_code) || ''}${g.marketing_carrier_flight_number || ''}`),
      bag,
    };
  });
  const c = o.conditions || {};
  return {
    id: o.id,
    total: Number(o.total_amount),
    currency: o.total_currency,
    owner: { code: o.owner && o.owner.iata_code, name: o.owner && o.owner.name, logo: o.owner && o.owner.logo_symbol_url },
    slices,
    bag: slices.every(s => s.bag),
    flex: !!(c.change_before_departure && c.change_before_departure.allowed),
    refundable: !!(c.refund_before_departure && c.refund_before_departure.allowed),
    expires: o.expires_at,
    passengers: (o.passengers || []).map(p => ({ id: p.id, type: p.type, age: p.age ?? null })),
    places,
  };
}
