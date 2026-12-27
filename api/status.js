import { handler, mode, bookingEnabled } from '../lib/duffel.js';
import { claudeReady } from '../lib/claude.js';
import { revolutReady, revolutMode, haloFee, keyKind } from '../lib/revolut.js';

// Tells the page what is switched on: live fares, booking, how customers pay, and the Claude assistant.
export default handler(['GET'], async () => ({
  live: mode() !== 'off',
  mode: mode(),
  booking: bookingEnabled(),
  pay: revolutReady() ? 'revolut' : 'duffel-cards',
  payMode: revolutReady() ? revolutMode() : null,
  payKey: keyKind(),
  fee: haloFee(),
  ask: mode() !== 'off' && claudeReady(),
}));
