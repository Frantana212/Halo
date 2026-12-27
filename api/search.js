import { handler, duffel, body, parseSearch, offerRequestBody, mapOffer } from '../lib/duffel.js';
import { withFee } from '../lib/revolut.js';

// POST /api/search  { slices:[{f,t,date}], adults, children:[ages], cabin }
// Creates a Duffel offer request and returns the offers in Halo's format.
export default handler(['POST'], async (req) => {
  const q = parseSearch(body(req));
  const data = await duffel('/air/offer_requests?return_offers=true&supplier_timeout=15000', {
    method: 'POST',
    body: offerRequestBody(q),
    timeoutMs: 28000,
  });
  const offers = (data.offers || [])
    .sort((a, b) => Number(a.total_amount) - Number(b.total_amount))
    .slice(0, 60)
    .map(mapOffer)
    .map(withFee); // all-in prices: fare + Halo fee
  const places = Object.assign({}, ...offers.map(o => o.places));
  offers.forEach(o => delete o.places);
  return {
    requestId: data.id,
    passengers: (data.passengers || []).map(p => ({ id: p.id, type: p.type, age: p.age ?? null })),
    offers,
    places,
  };
});
