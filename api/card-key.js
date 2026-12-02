import { handler, duffel, mode } from '../lib/duffel.js';

// POST /api/card-key — a short-lived (1 hour) key that lets the page show
// Duffel's secure card form and run the 3D Secure bank check. Safe for the browser.
export default handler(['POST'], async () => {
  const data = await duffel('/identity/component_client_keys', { method: 'POST', body: {}, timeoutMs: 10000 });
  return { clientKey: data.component_client_key, test: mode() === 'test' };
});
