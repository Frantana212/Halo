import { handler, body, httpError, bookingEnabled, mode } from '../lib/duffel.js';
import { checkContact, checkOfferId, getOffer, checkPassengers, createOrder } from '../lib/order.js';

// POST /api/book — Duffel Cards route (used when Revolut payments are not set up).
// { offerId, expectedTotal, threeDSecureSessionId, passengers:[{id,title,given_name,family_name,born_on,gender}], email, phone }
//
// The customer's card is captured by Duffel's card form and checked by 3D Secure
// (threeDSecureSessionId); the airline charges the card for the fare. Without a
// session id the order is paid from your Duffel balance, which is test mode only.
// Live bookings stay off until ALLOW_LIVE_BOOKINGS=true.
export default handler(['POST'], async (req) => {
  if (!bookingEnabled()) {
    throw httpError(403, mode() === 'live'
      ? 'Live booking is switched off until customer payments are set up.'
      : 'Booking is not available.');
  }
  const b = body(req);
  const offerId = checkOfferId(b.offerId);
  const contact = checkContact(b);
  const sid = b.threeDSecureSessionId ? String(b.threeDSecureSessionId) : '';
  if (sid && !/^[A-Za-z0-9_]{6,100}$/.test(sid)) throw httpError(400, 'Invalid card check reference.');
  if (!sid && mode() !== 'test') throw httpError(400, 'Card payment is required.');

  const offer = await getOffer(offerId);
  if (b.expectedTotal != null && Number(offer.total_amount) > Number(b.expectedTotal) + 0.001) {
    throw httpError(409, `The price changed to ${offer.total_currency} ${offer.total_amount}. Review it and confirm again.`);
  }
  const passengers = checkPassengers(b.passengers, offer, contact);
  const order = await createOrder(offer, passengers,
    sid ? { type: 'card', three_d_secure_session_id: sid } : { type: 'balance' });
  return {
    orderId: order.id,
    ref: order.booking_reference,
    total: Number(order.total_amount),
    currency: order.total_currency,
    test: mode() === 'test',
    paidBy: sid ? 'card' : 'balance',
  };
});
