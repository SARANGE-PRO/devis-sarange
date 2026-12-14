import assert from 'node:assert/strict';
import { isUntouchedDraft, STALE_ROOT_FIELDS, staleRootFieldsToPurge } from '../lib/stale-root-fields.mjs';

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

// Brouillon passé en variantes : les champs mono-option sont restés en base.
const staleDraft = () => ({
  status: 'draft',
  payload: {
    variantsMode: true,
    variants: [{ id: 'v1', name: 'Standard', cartItems: [{ id: 'a' }], tvaRate: 5.5, quoteSettings: {} }],
    cartItems: [{ id: 'ancien' }],
    tvaRate: 10,
    quoteSettings: { discountPercent: 5 },
  },
  signatureWorkflow: { status: 'draft' },
  invoicing: { v: 1 },
});
const variantsPayload = { variantsMode: true, variants: [{ id: 'v1' }], activeVariantId: 'v1' };

run('brouillon à variantes jamais envoyé : les trois champs racine sont retirés', () => {
  assert.deepEqual(staleRootFieldsToPurge({ storedQuote: staleDraft(), nextPayload: variantsPayload }), [
    'cartItems',
    'tvaRate',
    'quoteSettings',
  ]);
  assert.deepEqual(STALE_ROOT_FIELDS, ['cartItems', 'tvaRate', 'quoteSettings']);
});

run('seulement ces trois champs, et seulement ceux présents en base', () => {
  const quote = staleDraft();
  delete quote.payload.tvaRate;
  quote.payload.reference = 'Chantier';
  quote.payload.clientData = { nom: 'X' };
  assert.deepEqual(staleRootFieldsToPurge({ storedQuote: quote, nextPayload: variantsPayload }), ['cartItems', 'quoteSettings']);
  const clean = staleDraft();
  for (const field of STALE_ROOT_FIELDS) delete clean.payload[field];
  assert.deepEqual(staleRootFieldsToPurge({ storedQuote: clean, nextPayload: variantsPayload }), []);
});

run('devis mono-option : rien n’est retiré (ce sont ses vrais champs)', () => {
  assert.deepEqual(
    staleRootFieldsToPurge({ storedQuote: staleDraft(), nextPayload: { cartItems: [], tvaRate: 5.5, quoteSettings: {} } }),
    []
  );
  assert.deepEqual(staleRootFieldsToPurge({ storedQuote: staleDraft(), nextPayload: { variantsMode: false } }), []);
});

run('devis envoyé (ou envoyé puis modifié) : rien n’est retiré', () => {
  const traces = [
    { status: 'sent', sessionId: 'qs_1', sentAt: '2026-12-01' },
    { status: 'viewed', sessionId: 'qs_1' },
    { status: 'refused', refusedAt: '2026-12-02' },
    { status: 'expired', expiredAt: '2026-12-02' },
    // Envoyé puis modifié : la session est invalidée, le statut repasse en brouillon.
    { status: 'draft', sessionId: null, sentAt: null, needsResend: true, invalidatedAt: '2026-12-03', lastKnownStatus: 'sent' },
  ];
  for (const signatureWorkflow of traces) {
    const quote = { ...staleDraft(), signatureWorkflow };
    assert.equal(isUntouchedDraft(quote), false, JSON.stringify(signatureWorkflow));
    assert.deepEqual(staleRootFieldsToPurge({ storedQuote: quote, nextPayload: variantsPayload }), []);
  }
  assert.deepEqual(staleRootFieldsToPurge({ storedQuote: { ...staleDraft(), status: 'sent' }, nextPayload: variantsPayload }), []);
});

run('enregistrement qui fait partie d’un envoi : rien n’est retiré', () => {
  assert.deepEqual(staleRootFieldsToPurge({ storedQuote: staleDraft(), nextPayload: variantsPayload, sending: true }), []);
});

run('devis signé (verrouillé) : rien n’est retiré', () => {
  const byWorkflow = { ...staleDraft(), signatureWorkflow: { status: 'signed', signedAt: '2026-12-02', sessionId: 'qs_1' } };
  const byRootStatus = { ...staleDraft(), status: 'signed', signatureWorkflow: undefined };
  const signedAtOnly = { ...staleDraft(), signatureWorkflow: { signedAt: '2026-12-02' } };
  for (const quote of [byWorkflow, byRootStatus, signedAtOnly]) {
    assert.deepEqual(staleRootFieldsToPurge({ storedQuote: quote, nextPayload: variantsPayload }), []);
  }
});

run('devis facturé (invoicingSigned) : rien n’est retiré', () => {
  const quote = { ...staleDraft(), invoicingSigned: { v: 1, matchesSignedTotal: true } };
  assert.deepEqual(staleRootFieldsToPurge({ storedQuote: quote, nextPayload: variantsPayload }), []);
});

// Écriture en fusion de Firestore (setDoc merge) : les objets sont fusionnés
// champ par champ, les tableaux remplacés, les champs absents conservés.
const firestoreMerge = (stored, update, deleted = []) => {
  const result = { ...stored };
  for (const [key, value] of Object.entries(update)) {
    result[key] =
      value && typeof value === 'object' && !Array.isArray(value) && stored?.[key] && typeof stored[key] === 'object' && !Array.isArray(stored[key])
        ? firestoreMerge(stored[key], value)
        : value;
  }
  for (const key of deleted) delete result[key];
  return result;
};

run('brouillon nettoyé puis repassé sans options : le contenu de l’option restante est écrit à la racine', () => {
  const quote = staleDraft();
  const purge = staleRootFieldsToPurge({ storedQuote: quote, nextPayload: variantsPayload });
  const cleaned = { ...quote, payload: firestoreMerge(quote.payload, {}, purge) };
  assert.equal(cleaned.payload.cartItems, undefined);

  // L'éditeur supprime les options jusqu'à la dernière : elle repasse dans le
  // devis classique (handleDeleteVariant → loadVariantIntoBuffer), enregistré en mono.
  const only = cleaned.payload.variants[0];
  const monoPayload = { cartItems: only.cartItems, tvaRate: only.tvaRate, quoteSettings: only.quoteSettings };
  assert.deepEqual(staleRootFieldsToPurge({ storedQuote: cleaned, nextPayload: monoPayload }), []);
  const saved = firestoreMerge(cleaned.payload, monoPayload);
  assert.deepEqual(saved.cartItems, [{ id: 'a' }]);
  assert.equal(saved.tvaRate, 5.5);
  assert.deepEqual(saved.quoteSettings, {});
});

run('aucune modification des devis existants : le devis lu n’est pas touché', () => {
  const quote = staleDraft();
  const before = JSON.stringify(quote);
  staleRootFieldsToPurge({ storedQuote: quote, nextPayload: variantsPayload });
  assert.equal(JSON.stringify(quote), before);
  assert.deepEqual(staleRootFieldsToPurge({ storedQuote: null, nextPayload: variantsPayload }), []);
  assert.deepEqual(staleRootFieldsToPurge(), []);
});
