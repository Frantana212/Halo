import { handler, duffel, body, httpError, bookingEnabled, mode } from '../lib/duffel.js';

// POST /api/book
// { offerId, expectedTotal, threeDSecureSessionId, passengers:[{id,title,given_name,family_name,born_on,gender}], email, phone }
//
// Payment: the customer's card, captured by Duffel's card form and checked by
// 3D Secure in the browser (threeDSecureSessionId). The airline charges the card
// for the fare. Without a session id the order is paid from your Duffel balance,
// which is only allowed in test mode.
// Live bookings stay switched off until Duffel approves card payments for your
// account and you set ALLOW_LIVE_BOOKINGS=true.
const TITLES = ['mr', 'ms', 'mrs', 'miss', 'dr'];

export default handler(['POST'], async (req) => {
  if (!bookingEnabled()) {
    throw httpError(403, mode() === 'live'
      ? 'Live booking is switched off until customer payments are set up.'
      : 'Booking is not available.');
  }
  const b = body(req);
  const offerId = String(b.offerId || '');
  if (!/^off_[A-Za-z0-9]+$/.test(offerId)) throw httpError(400, 'Invalid offer id.');
  const email = String(b.email || '').trim();
  const phone = String(b.phone || '').replace(/[\s()-]/g, '');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw httpError(400, 'Enter a valid email.');
  if (!/^\+\d{7,15}$/.test(phone)) throw httpError(400, 'Enter a phone number with country code, e.g. +447700900123.');
  const sid = b.threeDSecureSessionId ? String(b.threeDSecureSessionId) : '';
  if (sid && !/^[A-Za-z0-9_]{6,100}$/.test(sid)) throw httpError(400, 'Invalid card check reference.');
  if (!sid && mode() !== 'test') throw httpError(400, 'Card payment is required.');
  const pax = Array.isArray(b.passengers) ? b.passengers : [];
  if (!pax.length || pax.length > 9) throw httpError(400, 'Passenger details are missing.');

  // Always re-fetch the offer so we pay the current price.
  const offer = await duffel(`/air/offers/${offerId}?return_available_services=false`, { timeoutMs: 15000 });
  if (b.expectedTotal != null && Number(offer.total_amount) > Number(b.expectedTotal) + 0.001) {
    throw httpError(409, `The price changed to ${offer.total_currency} ${offer.total_amount}. Review it and confirm again.`);
  }
  const ids = new Set((offer.passengers || []).map(p => p.id));
  const passengers = pax.map((p, i) => {
    const title = String(p.title || '').toLowerCase();
    const g = String(p.gender || '').toLowerCase();
    const given = String(p.given_name || '').trim(), family = String(p.family_name || '').trim();
    if (!ids.has(p.id)) throw httpError(400, 'Passenger list does not match this offer. Search again.');
    if (!TITLES.includes(title) || !['m', 'f'].includes(g)) throw httpError(400, `Traveller ${i + 1}: choose title and gender.`);
    if (!given || !family) throw httpError(400, `Traveller ${i + 1}: enter given and family name.`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.born_on || ''))) throw httpError(400, `Traveller ${i + 1}: enter date of birth.`);
    return { id: p.id, title, gender: g, given_name: given, family_name: family, born_on: p.born_on, email, phone_number: phone };
  });

  const order = await duffel('/air/orders', {
    method: 'POST',
    timeoutMs: 45000,
    body: {
      type: 'instant',
      selected_offers: [offerId],
      passengers,
      payments: [sid
        ? { type: 'card', currency: offer.total_currency, amount: offer.total_amount, three_d_secure_session_id: sid }
        : { type: 'balance', currency: offer.total_currency, amount: offer.total_amount }],
    },
  });
  return {
    orderId: order.id,
    ref: order.booking_reference,
    total: Number(order.total_amount),
    currency: order.total_currency,
    test: mode() === 'test',
    paidBy: sid ? 'card' : 'balance',
  };
});
