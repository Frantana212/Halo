import { handler, body, httpError, bookingEnabled } from '../lib/duffel.js';
import { checkContact, checkOfferId } from '../lib/order.js';
import { settle } from '../lib/settle.js';

// POST /api/pay-complete — step 2, after the customer paid in the Revolut pop-up.
// { revolutOrderId, offerId, passengers, email, phone }
//
// The Revolut order uses manual capture, so the customer's money is HELD, not taken.
// We book with Duffel (paid from the Duffel balance) and only take the money once the
// airline confirms; if booking fails the hold is released. If the customer closes the
// page, /api/revolut-webhook finishes the same job. Calling this twice is safe.
export default handler(['POST'], async (req) => {
  if (!bookingEnabled()) throw httpError(403, 'Booking is switched off.');
  const b = body(req);
  return settle(String(b.revolutOrderId || ''), {
    offerId: checkOfferId(b.offerId),
    contact: checkContact(b),
    passengers: b.passengers,
    source: 'browser',
    waitMs: 30000,
  });
});
