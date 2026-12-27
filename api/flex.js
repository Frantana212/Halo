import { handler, duffel, body, parseSearch, offerRequestBody } from '../lib/duffel.js';
import { haloFee } from '../lib/revolut.js';

// POST /api/flex — same body as /api/search.
// Re-runs the search with every date shifted by -3..+3 days (trip length kept)
// and returns the cheapest total for each shift. Costs up to 6 extra searches.
const shift = (d, k) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); };

export default handler(['POST'], async (req) => {
  const q = parseSearch(body(req));
  const today = new Date().toISOString().slice(0, 10);
  const shifts = [-3, -2, -1, 1, 2, 3].filter(k => shift(q.slices[0].date, k) >= today);
  const results = await Promise.allSettled(shifts.map(async k => {
    const s = { ...q, slices: q.slices.map(x => ({ ...x, date: shift(x.date, k) })) };
    const data = await duffel('/air/offer_requests?return_offers=true&supplier_timeout=10000', {
      method: 'POST', body: offerRequestBody(s), timeoutMs: 25000,
    });
    const offers = data.offers || [];
    if (!offers.length) return { shift: k, date: s.slices[0].date, min: null, currency: null };
    const best = offers.reduce((a, b) => (Number(b.total_amount) < Number(a.total_amount) ? b : a));
    const fare = Number(best.total_amount);
    return { shift: k, date: s.slices[0].date, min: Math.round((fare + haloFee(fare)) * 100) / 100, currency: best.total_currency };
  }));
  return { days: results.filter(r => r.status === 'fulfilled').map(r => r.value) };
});
