// Duffel card form + 3D Secure, bundled for the plain-HTML Halo page.
// Built by `npm run build` into public/halo-card.js and exposed as window.HaloCard.
import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { DuffelCardForm, useDuffelCardFormActions, createThreeDSecureSession } from '@duffel/components';

function CardForm({ clientKey, api }) {
  const { ref, createCardForTemporaryUse } = useDuffelCardFormActions();
  useEffect(() => { api.submit = createCardForTemporaryUse; }, [createCardForTemporaryUse]);
  return (
    <DuffelCardForm
      ref={ref}
      clientKey={clientKey}
      intent="to-create-card-for-temporary-use"
      onValidateSuccess={() => api.onValid(true)}
      onValidateFailure={() => api.onValid(false)}
      onCreateCardForTemporaryUseSuccess={(card) => api.onCard(card)}
      onCreateCardForTemporaryUseFailure={(err) => api.onError(err)}
    />
  );
}

window.HaloCard = {
  // Renders the secure card form (an iframe served by Duffel) into `el`.
  mount(el, clientKey, handlers = {}) {
    const api = {
      submit: null,
      onValid: handlers.onValid || (() => {}),
      onCard: handlers.onCard || (() => {}),
      onError: handlers.onError || (() => {}),
    };
    const root = createRoot(el);
    root.render(<CardForm clientKey={clientKey} api={api} />);
    return {
      submit() { if (api.submit) api.submit(); else api.onError(new Error('Card form is still loading.')); },
      unmount() { root.unmount(); },
    };
  },
  // Runs the bank check (3D Secure). Resolves with the session; status must be "ready_for_payment".
  threeDS(clientKey, cardId, offerId) {
    return createThreeDSecureSession(clientKey, cardId, offerId, [], true);
  },
};
