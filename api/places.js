import { handler, duffel, httpError } from '../lib/duffel.js';

// Airport / city autocomplete: GET /api/places?q=lon
export default handler(['GET'], async (req) => {
  const q = String((req.query && req.query.q) || '').trim();
  if (q.length < 2) return { places: [] };
  if (q.length > 60) throw httpError(400, 'Query too long.');
  const data = await duffel(`/places/suggestions?query=${encodeURIComponent(q)}`, { timeoutMs: 8000 });
  const places = (data || []).filter(p => p.iata_code).slice(0, 10).map(p => {
    const a = (p.airports && p.airports[0]) || {};
    return {
      code: p.iata_code,
      type: p.type,
      name: p.name,
      city: p.city_name || (p.city && p.city.name) || p.name,
      country: p.iata_country_code || '',
      lat: p.latitude ?? a.latitude ?? null,
      lon: p.longitude ?? a.longitude ?? null,
    };
  });
  return { places };
});
