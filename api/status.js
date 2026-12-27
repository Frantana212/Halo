import { handler, mode, bookingEnabled } from '../lib/duffel.js';
import { claudeReady } from '../lib/claude.js';
import { storeReady } from '../lib/store.js';
import { revolutReady, revolutMode, feeConfig, keyKind } from '../lib/revolut.js';

// Tells the page what is switched on: live fares, booking, how customers pay, and the Claude assistant.
export default handler(['GET'], async () => ({
  live: mode() !== 'off',
  mode: mode(),
  booking: bookingEnabled(),
  pay: revolutReady() ? 'revolut' : 'duffel-cards',
  payMode: revolutReady() ? revolutMode() : null,
  payKey: keyKind(),
  feeIncluded: revolutReady() && (feeConfig().fixed > 0 || feeConfig().percent > 0), // prices already include Halo's fee
  safeguard: revolutReady() && storeReady(), // bookings finish even if the customer closes the page
  ask: mode() !== 'off' && claudeReady(),
}));
