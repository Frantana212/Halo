import { handler, duffel, body, httpError, offerRequestBody, mapOffer } from '../lib/duffel.js';
import { askWithTool } from '../lib/claude.js';
import { withFee } from '../lib/revolut.js';

// POST /api/ask  { q: "somewhere warm in February under £300", from: "LHR" }
// Claude turns the request into up to 4 concrete searches, Halo prices them live
// with Duffel, and returns a shortlist with Claude's reason for each idea.

const CABINS = { economy: 'Economy', premium_economy: 'Premium', business: 'Business', first: 'First' };
const DUFFEL_CABIN = { Economy: 'economy', Premium: 'premium_economy', Business: 'business', First: 'first' };

const TOOL = {
  name: 'plan_flight_searches',
  description: 'Turn the traveller\'s request into concrete flight searches Halo can price.',
  schema: {
    type: 'object',
    properties: {
      intro: { type: 'string', description: 'One friendly sentence (max 25 words) summarising what you looked for.' },
      clarify: { type: 'string', description: 'If the request is not about flights or is impossible to act on, a short question back. Otherwise an empty string.' },
      origin: { type: 'string', description: 'IATA airport or city code to fly from, e.g. LON, LHR, MAN.' },
      adults: { type: 'integer', minimum: 1, maximum: 9 },
      child_ages: { type: 'array', items: { type: 'integer', minimum: 2, maximum: 17 } },
      cabin: { type: 'string', enum: Object.keys(CABINS) },
      budget_per_person: { type: 'number', description: 'Max price per person if the traveller gave one, in their currency. 0 if none.' },
      ideas: {
        type: 'array', maxItems: 4,
        items: {
          type: 'object',
          properties: {
            destination: { type: 'string', description: 'IATA airport or city code.' },
            city: { type: 'string' },
            country: { type: 'string' },
            depart: { type: 'string', description: 'YYYY-MM-DD' },
            return: { type: 'string', description: 'YYYY-MM-DD, or an empty string for one way.' },
            why: { type: 'string', description: 'Why it fits the request, max 20 words. No prices.' },
          },
          required: ['destination', 'city', 'depart', 'return', 'why'],
        },
      },
    },
    required: ['intro', 'clarify', 'origin', 'adults', 'child_ages', 'cabin', 'budget_per_person', 'ideas'],
  },
};

const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

// GET /api/ask?q=...&from=LHR does the same, for quick checks from a browser.
export default handler(['POST', 'GET'], async (req) => {
  const b = req.method === 'GET' ? (req.query || {}) : body(req);
  const q = String(b.q || '').trim();
  if (q.length < 3) throw httpError(400, 'Tell Halo where or what kind of trip you have in mind.');
  if (q.length > 400) throw httpError(400, 'Keep it under 400 characters.');
  const from = /^[A-Z]{3}$/.test(String(b.from || '')) ? b.from : 'LON';
  const today = new Date().toISOString().slice(0, 10);
  const last = addDays(today, 330);

  const plan = await askWithTool({
    tool: TOOL,
    system: [
      'You are Halo, a flight search assistant for travellers in the UK.',
      `Today is ${today}. Only plan departures between ${addDays(today, 1)} and ${last}.`,
      `If the traveller gives no origin, use ${from}. Prefer city codes (LON, PAR, NYC) when any airport in the city is fine.`,
      'Suggest up to 4 distinct destinations that genuinely fit (weather, season, trip length, interests, budget). If they named one destination, give just that one, with sensible dates.',
      'If they give no dates, pick the next sensible dates for what they describe. Default trip length 7 nights unless stated. Default 1 adult, economy.',
      'Never invent prices; Halo will price every idea live. Only use real IATA codes you are confident about.',
      'If the request is not about travel, or asks for something unsafe, set clarify and return no ideas.',
    ].join(' '),
    user: q,
  });

  if (plan.clarify && !(plan.ideas || []).length) return { intro: plan.clarify, ideas: [], clarify: true };

  const adults = Math.min(9, Math.max(1, parseInt(plan.adults, 10) || 1));
  const children = (Array.isArray(plan.child_ages) ? plan.child_ages : []).map(Number).filter(a => Number.isInteger(a) && a >= 2 && a <= 17).slice(0, 9 - adults);
  const cabin = CABINS[plan.cabin] || 'Economy';
  const origin = /^[A-Z]{3}$/.test(String(plan.origin || '').toUpperCase()) ? plan.origin.toUpperCase() : from;
  const ideas = (plan.ideas || []).slice(0, 4).filter(i =>
    /^[A-Z]{3}$/.test(String(i.destination || '').toUpperCase()) && i.destination.toUpperCase() !== origin &&
    isDate(i.depart) && i.depart > today && i.depart <= last &&
    (!i.return || (isDate(i.return) && i.return >= i.depart && i.return <= last)));

  const priced = await Promise.all(ideas.map(async (i) => {
    const to = i.destination.toUpperCase();
    const slices = [{ f: origin, t: to, date: i.depart }];
    if (i.return) slices.push({ f: to, t: origin, date: i.return });
    const idea = { to, city: String(i.city || to).slice(0, 60), country: String(i.country || '').slice(0, 60), why: String(i.why || '').slice(0, 200), depart: i.depart, ret: i.return || null, slices };
    try {
      const data = await duffel('/air/offer_requests?return_offers=true&supplier_timeout=10000', {
        method: 'POST', timeoutMs: 22000,
        body: offerRequestBody({ slices, adults, children, cabin: DUFFEL_CABIN[cabin] }),
      });
      const offers = data.offers || [];
      if (!offers.length) return { ...idea, price: null };
      const best = withFee(mapOffer(offers.reduce((a, c) => (Number(c.total_amount) < Number(a.total_amount) ? c : a))));
      return { ...idea, price: best.total, currency: best.currency, owner: best.owner.name, stops: Math.max(...best.slices.map(s => s.s)), minutes: best.slices[0].m, options: offers.length, places: best.places };
    } catch (e) {
      return { ...idea, price: null, error: true };
    }
  }));

  const budget = Number(plan.budget_per_person) > 0 ? Number(plan.budget_per_person) : null;
  const pax = adults + children.length;
  priced.forEach(p => { p.withinBudget = budget == null || p.price == null ? null : p.price / pax <= budget; });
  priced.sort((a, b) => (a.price == null) - (b.price == null) || (a.price || 0) - (b.price || 0));

  return {
    intro: String(plan.intro || '').slice(0, 300),
    origin, adults, children, cabin, budget,
    ideas: priced,
  };
});
