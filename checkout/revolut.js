// Revolut card pop-up, bundled for the plain-HTML Halo page as window.HaloRevolut.
import RevolutCheckout from '@revolut/checkout';

window.HaloRevolut = {
  // Opens Revolut's secure payment pop-up for an order token.
  // Resolves when paid; rejects with { cancelled: true } or the error.
  async pay(token, mode, { email, name } = {}) {
    const instance = await RevolutCheckout(token, mode === 'prod' ? 'prod' : 'sandbox');
    return new Promise((resolve, reject) => {
      instance.payWithPopup({
        email,
        name,
        onSuccess() { resolve(true); },
        onError(error) { reject(error instanceof Error ? error : new Error(String(error && error.message || error || 'Payment failed'))); },
        onCancel() { const e = new Error('cancelled'); e.cancelled = true; reject(e); },
      });
    });
  },
};
