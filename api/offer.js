import { handler, duffel, httpError, mapOffer } from '../lib/duffel.js';
import { withFee } from '../lib/revolut.js';

// GET /api/offer?id=off_...  — latest price and availability before checkout.
export default handler(['GET'], async (req) => {
  const id = String((req.query && req.query.id) || '');
  if (!/^off_[A-Za-z0-9]+$/.test(id)) throw httpError(400, 'Invalid offer id.');
  const o = await duffel(`/air/offers/${id}?return_available_services=false`, { timeoutMs: 15000 });
  const m = withFee(mapOffer(o));
  delete m.places;
  return { offer: m };
});
