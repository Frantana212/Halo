import { handler, mode, bookingEnabled } from '../lib/duffel.js';
import { claudeReady } from '../lib/claude.js';

// Tells the page whether live fares, booking and the Claude assistant are available.
export default handler(['GET'], async () => ({
  live: mode() !== 'off',
  mode: mode(),
  booking: bookingEnabled(),
  ask: mode() !== 'off' && claudeReady(),
}));
