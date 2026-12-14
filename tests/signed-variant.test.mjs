import assert from 'node:assert/strict';
import {
  EMPTY_OPTION_MESSAGE,
  NO_OPTION_MESSAGE,
  getMonoSendContent,
  resolveSentVariantId,
  signedVariantFields,
} from '../lib/signed-variant.mjs';
import { signedTotalTTCCentsOf } from '../lib/invoicing-freeze.mjs';

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

// Comme DV-263341036 : devis à options, des lignes périmées restées à la racine
// (dont un métrage à 100 €), option active « phonique ».
const standard = { id: 'v1', name: 'Standard', cartItems: [{ id: 'a', productId: 'fenetre-2v' }], tvaRate: 10, quoteSettings: { a: 1 } };
const phonique = { id: 'v2', name: 'Phonique', cartItems: [{ id: 'b', productId: 'fenetre-2v' }], tvaRate: 5.5, quoteSettings: null };
const stale = [{ id: 'old', productId: 'service-metrage', unitPrice: 100 }];
const payload = { variantsMode: true, activeVariantId: 'v2', variants: [standard, phonique], cartItems: stale, tvaRate: 20 };

run('option envoyée : seulement celle transmise par le poste, et si elle existe sur le devis', () => {
  assert.equal(resolveSentVariantId({ payload, sentVariantId: 'v1' }), 'v1');
  assert.equal(resolveSentVariantId({ payload, sentVariantId: 'inconnue' }), null);
  assert.equal(resolveSentVariantId({ payload, sentVariantId: '' }), null, 'jamais devinée depuis l\'option active');
  assert.equal(resolveSentVariantId({ payload }), null);
});

run('envoi multi-options ou devis sans options : rien à l\'envoi', () => {
  assert.equal(resolveSentVariantId({ payload, sentVariantId: 'v1', multiVariantSend: true }), null);
  assert.equal(resolveSentVariantId({ payload: { cartItems: stale }, sentVariantId: 'v1' }), null);
  assert.equal(resolveSentVariantId({}), null);
});

run('envoi depuis « Mes devis » : jamais les lignes périmées de la racine', () => {
  assert.deepEqual(getMonoSendContent(payload, payload.variants), {
    multiple: true,
    sentVariantId: null,
    cartItems: [],
    tvaRate: 10,
    quoteSettings: null,
    blockedMessage: null,
  });
  const single = { ...payload, variants: [standard], activeVariantId: 'v1' };
  const content = getMonoSendContent(single, single.variants);
  assert.equal(content.multiple, false);
  assert.equal(content.sentVariantId, 'v1');
  assert.deepEqual(content.cartItems, standard.cartItems);
  assert.equal(content.tvaRate, 10);
  assert.deepEqual(content.quoteSettings, { a: 1 });
});

run('devis sans options : les champs racine tels quels, TVA 0 % conservée', () => {
  const content = getMonoSendContent({ cartItems: stale, tvaRate: 0, quoteSettings: null }, [{ id: 'var-1' }]);
  assert.equal(content.multiple, false);
  assert.equal(content.sentVariantId, null);
  assert.equal(content.cartItems, stale);
  assert.equal(content.tvaRate, 0);
  assert.equal(getMonoSendContent({}, []).tvaRate, 10, 'TVA absente : 10 % comme avant');
});

run('devis à options sans aucune option : envoi et PDF refusés, ni lignes périmées ni PDF vide', () => {
  // getQuoteVariants renvoie alors une option virtuelle tirée de la racine.
  const noOption = { variantsMode: true, variants: [], cartItems: stale, tvaRate: 20 };
  const content = getMonoSendContent(noOption, [{ id: 'var-1', cartItems: stale, tvaRate: 20 }]);
  assert.equal(content.blockedMessage, NO_OPTION_MESSAGE);
  assert.deepEqual(content.cartItems, [], 'jamais les lignes périmées de la racine');
  assert.equal(content.sentVariantId, null);
  assert.equal(content.multiple, false);
  // Racine déjà nettoyée (lib/stale-root-fields.mjs) : même refus.
  assert.equal(getMonoSendContent({ variantsMode: true, variants: [] }, [{ id: 'var-1' }]).blockedMessage, NO_OPTION_MESSAGE);
});

run('devis à une seule option sans ligne : envoi et PDF refusés', () => {
  const emptyOption = { id: 'v1', name: 'Standard', cartItems: [], tvaRate: 10 };
  const single = { variantsMode: true, variants: [emptyOption], cartItems: stale };
  assert.equal(getMonoSendContent(single, single.variants).blockedMessage, EMPTY_OPTION_MESSAGE);
  const missing = { variantsMode: true, variants: [{ id: 'v1' }] };
  assert.equal(getMonoSendContent(missing, missing.variants).blockedMessage, EMPTY_OPTION_MESSAGE);
  // Cas autorisés : rien de bloqué.
  assert.equal(getMonoSendContent({ ...payload, variants: [standard] }, [standard]).blockedMessage, null);
  assert.equal(getMonoSendContent(payload, payload.variants).blockedMessage, null);
  assert.equal(getMonoSendContent({ cartItems: stale }, []).blockedMessage, null);
  assert.notEqual(NO_OPTION_MESSAGE, EMPTY_OPTION_MESSAGE);
});

run('signature multi-options : option choisie, nom et TTC', () => {
  assert.deepEqual(signedVariantFields({}, { id: 'v2', name: 'Phonique', totalTTC: 3045.38 }), {
    selectedVariantId: 'v2',
    selectedVariantName: 'Phonique',
    selectedVariantTotalTTC: 3045.38,
  });
});

run('signature d\'une option envoyée seule : id et TTC du PDF, sans nom (e-mails inchangés)', () => {
  assert.deepEqual(signedVariantFields({ document: { sentVariantId: 'v1' }, quote: { totalTTC: 2953.75 } }), {
    selectedVariantId: 'v1',
    selectedVariantName: null,
    selectedVariantTotalTTC: 2953.75,
  });
  assert.deepEqual(signedVariantFields({ document: {}, quote: { totalTTC: 100 } }), {
    selectedVariantId: null,
    selectedVariantName: null,
    selectedVariantTotalTTC: null,
  });
});

run('même format que celui lu par la facturation (signedTotalTTCCentsOf)', () => {
  const fields = signedVariantFields({ document: { sentVariantId: 'v1' }, quote: { totalTTC: 3045.38 } });
  assert.equal(signedTotalTTCCentsOf({ signatureWorkflow: { totalTTC: 9999, ...fields } }), 304538);
});

console.log('Tous les tests de l\'option signée ont reussi.');
