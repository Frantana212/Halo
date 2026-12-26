// Shared booking helpers: check passenger details and create the Duffel order.
import { duffel, httpError } from './duffel.js';

const TITLES = ['mr', 'ms', 'mrs', 'miss', 'dr'];

export function checkContact(b) {
  const email = String(b.email || '').trim();
  const phone = String(b.phone || '').replace(/[\s()-]/g, '');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw httpError(400, 'Enter a valid email.');
  if (!/^\+\d{7,15}$/.test(phone)) throw httpError(400, 'Enter a phone number with country code, e.g. +447700900123.');
  return { email, phone };
}

export function checkOfferId(id) {
  const offerId = String(id || '');
  if (!/^off_[A-Za-z0-9]+$/.test(offerId)) throw httpError(400, 'Invalid offer id.');
  return offerId;
}

export const getOffer = offerId =>
  duffel(`/air/offers/${offerId}?return_available_services=false`, { timeoutMs: 15000 });

// Validates passengers against the offer and returns Duffel-ready passenger objects.
export function checkPassengers(raw, offer, { email, phone }) {
  const pax = Array.isArray(raw) ? raw : [];
  if (!pax.length || pax.length > 9) throw httpError(400, 'Passenger details are missing.');
  const ids = new Set((offer.passengers || []).map(p => p.id));
  if (pax.length !== ids.size) throw httpError(400, 'Passenger list does not match this offer. Search again.');
  return pax.map((p, i) => {
    const title = String(p.title || '').toLowerCase();
    const g = String(p.gender || '').toLowerCase();
    const given = String(p.given_name || '').trim(), family = String(p.family_name || '').trim();
    if (!ids.has(p.id)) throw httpError(400, 'Passenger list does not match this offer. Search again.');
    if (!TITLES.includes(title) || !['m', 'f'].includes(g)) throw httpError(400, `Traveller ${i + 1}: choose title and gender.`);
    if (!given || !family) throw httpError(400, `Traveller ${i + 1}: enter given and family name.`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.born_on || ''))) throw httpError(400, `Traveller ${i + 1}: enter date of birth.`);
    return { id: p.id, title, gender: g, given_name: given, family_name: family, born_on: p.born_on, email, phone_number: phone };
  });
}

export function createOrder(offer, passengers, payment, metadata) {
  return duffel('/air/orders', {
    method: 'POST',
    timeoutMs: 45000,
    body: {
      type: 'instant',
      selected_offers: [offer.id],
      passengers,
      payments: [{ ...payment, currency: offer.total_currency, amount: offer.total_amount }],
      ...(metadata ? { metadata } : {}),
    },
  });
}
