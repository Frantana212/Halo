import { handler, mode, bookingEnabled } from '../lib/duffel.js';

// Tells the page whether live fares are available and in which mode.
export default handler(['GET'], async () => ({
  live: mode() !== 'off',
  mode: mode(),
  booking: bookingEnabled(),
}));
