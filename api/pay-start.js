import { handler, body, httpError, bookingEnabled, mode } from '../lib/duffel.js';
import { checkContact, checkOfferId, getOffer, checkPassengers } from '../lib/order.js';
import { revolut, revolutMode, haloFee, minor } from '../lib/revolut.js';
import { savePending } from '../lib/settle.js';

// POST /api/pay-start — step 1 of a Revolut payment.
// Checks the passengers and the latest fare FIRST (so nobody pays for a booking that
// would be rejected), then creates a Revolut order for fare + Halo fee.
// Returns the order token for the Revolut pop-up.
export default handler(['POST'], async (req) => {
  if (!bookingEnabled()) throw httpError(403, 'Booking is switched off.');
  const b = body(req);
  const offerId = checkOfferId(b.offerId);
  const contact = checkContact(b);
  const offer = await getOffer(offerId);
  if (b.expectedTotal != null && Number(offer.total_amount) > Number(b.expectedTotal) + 0.001) {
    throw httpError(409, `The price changed to ${offer.total_currency} ${offer.total_amount}. Review it and confirm again.`);
  }
  checkPassengers(b.passengers, offer, contact);

  const fare = Number(offer.total_amount), fee = haloFee(fare);
  const route = (offer.slices || []).map(s => s.origin && s.origin.iata_code).join('-') +
    '-' + ((offer.slices || []).slice(-1)[0]?.destination?.iata_code || '');
  const order = await revolut('/api/orders', {
    method: 'POST',
    body: {
      amount: minor(fare + fee),
      currency: offer.total_currency,
      capture_mode: 'manual', // hold the money; capture only after the airline confirms
      description: `Halo flights ${route}`.slice(0, 100),
      merchant_order_data: { reference: offerId },
      metadata: { offer_id: offerId, fare: offer.total_amount, fee: fee.toFixed(2), duffel_mode: mode() },
    },
  });
  // Keep the booking details (encrypted) so Revolut's notification can finish the
  // booking even if the customer closes the page after paying.
  await savePending(order.id, { offerId, passengers: b.passengers, email: contact.email, phone: contact.phone })
    .catch(e => console.error('Store: could not save pending payment', order.id, e.message));
  return {
    orderId: order.id,
    token: order.token || order.public_id,
    mode: revolutMode(),
    fare, fee, total: (minor(fare + fee)) / 100, currency: offer.total_currency,
  };
});
