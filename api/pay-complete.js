import { handler, body, httpError, bookingEnabled, mode, duffel } from '../lib/duffel.js';
import { checkContact, checkOfferId, getOffer, checkPassengers, createOrder } from '../lib/order.js';
import { revolut, refundAll, capture, cancelHold, minor } from '../lib/revolut.js';

// POST /api/pay-complete — step 2, after the customer paid in the Revolut pop-up.
// { revolutOrderId, offerId, passengers, email, phone }
//
// The Revolut order is created with manual capture, so the customer's money is HELD
// (state "authorised"), not taken. We then book with Duffel (paid from the Duffel
// balance) and only take the money once the airline confirms. If booking fails, the
// hold is released, so the customer is never charged. Calling this twice is safe.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const getRev = rid => revolut(`/api/orders/${encodeURIComponent(rid)}`);

export default handler(['POST'], async (req) => {
  if (!bookingEnabled()) throw httpError(403, 'Booking is switched off.');
  const b = body(req);
  const offerId = checkOfferId(b.offerId);
  const contact = checkContact(b);
  const rid = String(b.revolutOrderId || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(rid)) throw httpError(400, 'Invalid payment reference.');

  // 1. Never trust the browser: ask Revolut what happened to THIS order.
  let paid = await getRev(rid);
  for (let i = 0; i < 12 && ['pending', 'processing'].includes(state(paid)); i++) { await sleep(2500); paid = await getRev(rid); }
  const meta = paid.metadata || {};
  if (meta.offer_id !== offerId) throw httpError(400, 'This payment is for a different booking.');
  if (Number(paid.amount) !== minor(Number(meta.fare) + Number(meta.fee || 0))) throw httpError(400, 'Payment amount does not match the booking.');

  const st = state(paid);
  if (['pending', 'processing'].includes(st)) {
    throw httpError(409, 'PROCESSING: Your bank is still confirming the payment. Please don\'t pay again. Tap "Check again" in a moment to finish your booking.');
  }
  if (!['authorised', 'completed'].includes(st)) {
    console.error('Payment not usable', rid, 'state:', st);
    throw httpError(402, 'The payment did not go through, so nothing was booked and you have not been charged.');
  }

  // 2. Already booked for this payment (repeat call)? Make sure the money is taken, then return it.
  const done = await findBooking(rid);
  if (done) { if (st === 'authorised') await capture(paid); return done; }

  // 3. Book with Duffel at the fare the customer paid for.
  let order;
  try {
    const offer = await getOffer(offerId);
    if (Number(offer.total_amount) > Number(meta.fare) + 0.001) throw httpError(409, 'The airline raised the price before we could book.');
    const passengers = checkPassengers(b.passengers, offer, contact);
    order = await createOrder(offer, passengers, { type: 'balance' }, { revolut_order_id: rid });
  } catch (e) {
    const again = await findBooking(rid).catch(() => null);
    if (again) { if (st === 'authorised') await capture(paid); return again; }
    // Not booked: release the hold (or refund if it was already captured).
    const released = st === 'authorised' ? await cancelHold(paid) : await refundAll(paid, 'Flight could not be booked');
    console.error('Booking failed after payment', rid, offerId, e.message, 'released:', released);
    throw httpError(409, (e.status === 409 ? e.message + ' ' : 'We could not complete the booking with the airline. ') +
      (released ? 'You have not been charged.' : 'Any money held on your card will be released automatically.'));
  }

  // 4. Seats confirmed: take the money.
  const captured = st === 'completed' ? true : await capture(paid);
  return {
    orderId: order.id,
    ref: order.booking_reference,
    total: Number(paid.amount) / 100,
    currency: paid.currency,
    test: mode() === 'test',
    paidBy: 'revolut',
    captured,
  };
});

function state(o) { return String((o && o.state) || '').toLowerCase(); }

// Looks for a Duffel order already created for this Revolut payment (newest 100 orders).
async function findBooking(rid) {
  const list = await duffel('/air/orders?limit=100', { timeoutMs: 15000 });
  const o = (list || []).find(x => x.metadata && x.metadata.revolut_order_id === rid);
  return o ? { orderId: o.id, ref: o.booking_reference, total: null, currency: o.total_currency, test: mode() === 'test', paidBy: 'revolut', repeat: true } : null;
}
