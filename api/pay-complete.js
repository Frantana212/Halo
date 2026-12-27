import { handler, body, httpError, bookingEnabled, mode, duffel } from '../lib/duffel.js';
import { checkContact, checkOfferId, getOffer, checkPassengers, createOrder } from '../lib/order.js';
import { revolut, refundAll, minor } from '../lib/revolut.js';

// POST /api/pay-complete — step 2, after the customer paid in the Revolut pop-up.
// { revolutOrderId, offerId, passengers, email, phone }
// Confirms with Revolut that THIS order was paid in full, then books with Duffel
// (paid from the Duffel balance). If booking fails, the customer is refunded in full.
export default handler(['POST'], async (req) => {
  if (!bookingEnabled()) throw httpError(403, 'Booking is switched off.');
  const b = body(req);
  const offerId = checkOfferId(b.offerId);
  const contact = checkContact(b);
  const rid = String(b.revolutOrderId || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(rid)) throw httpError(400, 'Invalid payment reference.');

  // 1. Never trust the browser: ask Revolut what was actually paid.
  // Right after the pop-up says "success", the order can still be processing for a few seconds.
  let paid = await revolut(`/api/orders/${encodeURIComponent(rid)}`);
  for (let i = 0; i < 10 && ['pending', 'processing'].includes(String(paid.state).toLowerCase()); i++) {
    await new Promise(r => setTimeout(r, 2000));
    paid = await revolut(`/api/orders/${encodeURIComponent(rid)}`);
  }
  const meta = paid.metadata || {};
  if (meta.offer_id !== offerId) throw httpError(400, 'This payment is for a different booking.');
  const expected = minor(Number(meta.fare) + Number(meta.fee || 0));
  const state = String(paid.state).toLowerCase();
  if (!['completed', 'authorised'].includes(state)) {
    console.error('Payment not completed', rid, 'state:', state);
    if (['pending', 'processing'].includes(state)) {
      throw httpError(409, 'PROCESSING: Your payment is still being confirmed by the bank. Please don\'t pay again. Tap "Check again" in a moment to finish your booking.');
    }
    throw httpError(402, 'The payment did not go through, so nothing was booked. If any money left your account, it will be returned automatically.');
  }
  if (Number(paid.amount) !== expected) throw httpError(400, 'Payment amount does not match the booking.');

  // 2. Already booked for this payment (e.g. the request was sent twice)? Return that booking.
  const done = await findBooking(rid);
  if (done) return done;

  // 3. Book with Duffel at the fare the customer paid for; refund if anything goes wrong.
  let offer;
  try {
    offer = await getOffer(offerId);
    if (Number(offer.total_amount) > Number(meta.fare) + 0.001) throw httpError(409, 'The airline raised the price before we could book.');
    const passengers = checkPassengers(b.passengers, offer, contact);
    const order = await createOrder(offer, passengers, { type: 'balance' }, { revolut_order_id: rid });
    return {
      orderId: order.id,
      ref: order.booking_reference,
      total: Number(paid.amount) / 100,
      currency: paid.currency,
      test: mode() === 'test',
      paidBy: 'revolut',
    };
  } catch (e) {
    const again = await findBooking(rid).catch(() => null);
    if (again) return again; // a parallel request booked it: never refund a real booking
    const refunded = await refundAll(paid, 'Flight could not be booked');
    console.error('Booking failed after payment', rid, offerId, e.message, 'refunded:', refunded);
    throw httpError(409, (e.status === 409 ? e.message + ' ' : 'We could not complete the booking with the airline. ') +
      (refunded ? 'Your payment has been refunded in full.' : 'We will refund your payment in full; please contact us if you do not see it within 5 working days.'));
  }
});

// Looks for a Duffel order already created for this Revolut payment (newest 100 orders).
async function findBooking(rid) {
  const list = await duffel('/air/orders?limit=100', { timeoutMs: 15000 });
  const o = (list || []).find(x => x.metadata && x.metadata.revolut_order_id === rid);
  return o ? { orderId: o.id, ref: o.booking_reference, total: null, currency: o.total_currency, test: mode() === 'test', paidBy: 'revolut', repeat: true } : null;
}
