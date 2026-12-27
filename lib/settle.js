// Finishes a Revolut payment: books with Duffel, then takes the held money, or
// releases the hold if booking fails. Used by BOTH the browser (/api/pay-complete)
// and Revolut's server-to-server notification (/api/revolut-webhook), so a booking
// still completes if the customer closes the page right after paying.
//
// Safe to call any number of times, from any number of places at once:
// a claim in the store makes sure only one caller ever books a given payment,
// and the outcome is saved so every later caller gets the same answer.
import { httpError, mode, duffel } from './duffel.js';
import { getOffer, checkPassengers, createOrder } from './order.js';
import { revolut, refundAll, capture, cancelHold, minor } from './revolut.js';
import { load, save, claim, storeReady } from './store.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const state = o => String((o && o.state) || '').toLowerCase();
export const getRev = rid => revolut(`/api/orders/${encodeURIComponent(rid)}`);
export const validRid = rid => /^[A-Za-z0-9-]{8,64}$/.test(String(rid || ''));

// Saved at /api/pay-start, so the booking can be finished without the browser.
export const savePending = (rid, data) => save(`pending/${rid}`, { ...data, at: Date.now() });

/**
 * @param rid      Revolut order id
 * @param opts.offerId, opts.contact, opts.passengers  from the browser (optional for the webhook)
 * @param opts.source  'browser' | 'webhook'
 * @param opts.waitMs  how long to wait for the bank / another caller
 */
export async function settle(rid, { offerId, contact, passengers, source = 'browser', waitMs = 30000 } = {}) {
  if (!validRid(rid)) throw httpError(400, 'Invalid payment reference.');
  const until = Date.now() + waitMs;

  // 1. Never trust the caller: ask Revolut what happened to THIS order.
  let paid = await getRev(rid);
  while (['pending', 'processing'].includes(state(paid)) && Date.now() < until) { await sleep(2500); paid = await getRev(rid); }
  const meta = paid.metadata || {};
  if (offerId && meta.offer_id !== offerId) throw httpError(400, 'This payment is for a different booking.');
  if (!/^off_[A-Za-z0-9]+$/.test(String(meta.offer_id || ''))) throw httpError(400, 'This payment is not a Halo booking.');
  if (Number(paid.amount) !== minor(Number(meta.fare) + Number(meta.fee || 0))) throw httpError(400, 'Payment amount does not match the booking.');

  // 2. Already finished (by the browser or by Revolut's notification)?
  const known = await outcome(rid, paid);
  if (known) return known;

  const st = state(paid);
  if (['pending', 'processing'].includes(st)) {
    throw httpError(409, 'PROCESSING: Your bank is still confirming the payment. Please don\'t pay again. Tap "Check again" in a moment to finish your booking.');
  }
  if (!['authorised', 'completed'].includes(st)) {
    console.error('Payment not usable', rid, 'state:', st, 'source:', source);
    throw httpError(402, 'The payment did not go through, so nothing was booked and you have not been charged.');
  }

  // 3. Who the passengers are: from the browser, or saved at pay-start.
  let pend = null;
  if (!passengers || !contact) {
    pend = await load(`pending/${rid}`);
    if (!pend) {
      if (source === 'webhook') return { skipped: 'no saved booking details' + (storeReady() ? '' : ' (store off)') };
      throw httpError(400, 'Passenger details are missing.');
    }
    passengers = pend.passengers; contact = { email: pend.email, phone: pend.phone };
  }

  // 4. Only one caller may book this payment. Everyone else waits for the outcome.
  if (!(await claim(`lock/${rid}`))) {
    while (Date.now() < until) {
      await sleep(2000);
      const r = await outcome(rid, await getRev(rid));
      if (r) return r;
    }
    throw httpError(409, 'PROCESSING: We\'re finishing your booking. Please don\'t pay again. Tap "Check again" in a moment.');
  }

  // 5. Book with Duffel at the fare the customer paid for.
  let order;
  try {
    const offer = await getOffer(meta.offer_id);
    if (Number(offer.total_amount) > Number(meta.fare) + 0.001) throw httpError(409, 'The airline raised the price before we could book.');
    const pax = checkPassengers(passengers, offer, contact);
    order = await createOrder(offer, pax, { type: 'balance' }, { revolut_order_id: rid });
  } catch (e) {
    const again = await findBooking(rid).catch(() => null);
    if (again) { if (st === 'authorised') await capture(paid); await save(`done/${rid}`, { ok: true, ...again }); return again; }
    // Not booked: release the hold (or refund if it was already captured).
    const released = st === 'authorised' ? await cancelHold(paid) : await refundAll(paid, 'Flight could not be booked');
    const message = (e.status === 409 ? e.message + ' ' : 'We could not complete the booking with the airline. ') +
      (released ? 'You have not been charged.' : 'Any money held on your card will be released automatically.');
    console.error('Booking failed after payment', rid, meta.offer_id, e.message, 'released:', released, 'source:', source);
    await save(`done/${rid}`, { ok: false, message }).catch(() => {});
    throw httpError(409, message);
  }

  // 6. Seats confirmed: take the money, and remember the outcome.
  const captured = st === 'completed' ? true : await capture(paid);
  const result = {
    orderId: order.id, ref: order.booking_reference,
    total: Number(paid.amount) / 100, currency: paid.currency,
    test: mode() === 'test', paidBy: 'revolut', captured,
  };
  await save(`done/${rid}`, { ok: true, ...result }).catch(e => console.error('Store: could not save outcome', rid, e.message));
  console.log('Booked', rid, order.booking_reference, 'source:', source);
  return result;
}

// The saved outcome, or a Duffel order already made for this payment.
async function outcome(rid, paid) {
  const st = state(paid);
  const done = await load(`done/${rid}`).catch(() => null);
  if (done) {
    if (!done.ok) throw httpError(409, done.message);
    if (st === 'authorised') await capture(paid);
    return { ...done, ok: undefined, captured: true, repeat: true };
  }
  const found = await findBooking(rid);
  if (found) { if (st === 'authorised') await capture(paid); return found; }
  return null;
}

// Looks for a Duffel order already created for this Revolut payment (newest 100 orders).
export async function findBooking(rid) {
  const list = await duffel('/air/orders?limit=100', { timeoutMs: 15000 });
  const o = (list || []).find(x => x.metadata && x.metadata.revolut_order_id === rid);
  return o ? { orderId: o.id, ref: o.booking_reference, total: null, currency: o.total_currency, test: mode() === 'test', paidBy: 'revolut', repeat: true } : null;
}
