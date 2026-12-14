// Variantes d'un devis partenaire : saisie reçue, variante qui fait foi,
// saisie stockée rejouée (duplication, recalcul).
import assert from 'node:assert/strict';

import {
  PARTNER_MAX_VARIANTS,
  partnerPayloadDeletions,
  partnerVariantLetter,
  partnerVariantName,
  pickPartnerVariant,
  sanitizePartnerVariantsInput,
  storedPartnerInput,
} from '../lib/partner/partner-variants.mjs';

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

run('saisie classique : une seule variante', () => {
  const list = sanitizePartnerVariantsInput({ dossier: { withPose: true }, details: { note: 'x' } });
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { id: 'var-1', name: '', dossier: { withPose: true }, details: { note: 'x' } });
});

run('variantes : bornées, identifiants sûrs et uniques, noms nettoyés', () => {
  const list = sanitizePartnerVariantsInput({
    variants: [
      { id: 'var-abc', name: '  Avec\u0007   pose ', dossier: { withPose: true } },
      { id: 'var-abc', name: 'Doublon', dossier: null },
      { id: '../evil', name: 'x'.repeat(100) },
      { id: 'var-4' },
    ],
  });
  assert.equal(list.length, PARTNER_MAX_VARIANTS);
  assert.deepEqual(list.map((variant) => variant.id), ['var-abc', 'var-2x', 'var-3']);
  assert.equal(list[0].name, 'Avec pose');
  assert.deepEqual(list[1].dossier, {});
  assert.equal(list[2].name.length, 60);
});

run('noms par défaut : Variante A, B, C', () => {
  assert.equal(partnerVariantLetter(0), 'A');
  assert.equal(partnerVariantLetter(2), 'C');
  assert.equal(partnerVariantName({ name: '' }, 1), 'Variante B');
  assert.equal(partnerVariantName({ name: 'Anthracite' }, 1), 'Anthracite');
});

run('variante qui fait foi : la signée, sinon la première ; dossier sans variantes', () => {
  const dossier = {
    variants: [
      { id: 'var-1', name: 'Fourniture', partnerAmount: 100 },
      { id: 'var-2', name: 'Avec pose', partnerAmount: 250 },
    ],
  };
  assert.equal(pickPartnerVariant(dossier, 'var-2').partnerAmount, 250);
  assert.equal(pickPartnerVariant(dossier, null).partnerAmount, 100);
  assert.equal(pickPartnerVariant(dossier, 'inconnue').partnerAmount, 100);
  const legacy = pickPartnerVariant({ partnerAmount: 80, withPose: true, totals: { ht: 1000 }, voletCount: 2 });
  assert.equal(legacy.partnerAmount, 80);
  assert.equal(legacy.withPose, true);
  assert.equal(legacy.totals.ht, 1000);
});

run('saisie stockée rejouée à l’identique', () => {
  const client = { nom: 'Essai' };
  assert.deepEqual(storedPartnerInput({ client, input: { dossier: { a: 1 }, details: { b: 2 } } }), {
    client,
    dossier: { a: 1 },
    details: { b: 2 },
  });
  const replay = storedPartnerInput({
    client,
    variants: [
      { id: 'var-1', name: 'A', input: { dossier: { withPose: false }, details: {} } },
      { id: 'var-2', name: 'B', input: { dossier: { withPose: true }, details: { note: 'n' } } },
    ],
  });
  assert.deepEqual(replay.variants.map((variant) => [variant.id, variant.dossier.withPose]), [['var-1', false], ['var-2', true]]);
  assert.deepEqual(sanitizePartnerVariantsInput(replay).map((variant) => variant.id), ['var-1', 'var-2']);
});

// ─── Devis partenaire repassé à une seule variante ──────────────────────────
const DELETE = Symbol('FieldValue.delete');

// Devis partenaire à deux variantes, tel qu'il est en base.
const partnerMultiQuote = () => ({
  status: 'draft',
  partnerQuote: { source: 'partenaire', partnerId: 'p1' },
  payload: {
    variantsMode: true,
    activeVariantId: 'var-1',
    variants: [
      { id: 'var-1', name: 'Sans pose', cartItems: [{ id: 'v1' }], tvaRate: 5.5, quoteSettings: {} },
      { id: 'var-2', name: 'Avec pose', cartItems: [{ id: 'v1' }, { id: 'pose' }], tvaRate: 5.5, quoteSettings: {} },
    ],
    clientData: { nom: 'X' },
  },
});
const monoPayload = { cartItems: [{ id: 'v1' }], tvaRate: 5.5, quoteSettings: {}, clientData: { nom: 'X' } };
const monoInput = { client: {}, dossier: {}, details: {}, variantsMode: false };
const deletions = (existingQuote, input, payload = monoPayload) =>
  partnerPayloadDeletions({ existingQuote, input, payload, deleteMarker: DELETE });

run('repassé à une variante (variantsMode: false explicite) : les champs de variantes sont retirés', () => {
  assert.deepEqual(deletions(partnerMultiQuote(), monoInput), {
    variantsMode: DELETE,
    variants: DELETE,
    activeVariantId: DELETE,
  });
});

run('variantsMode absent de la saisie : rien n’est retiré', () => {
  const { variantsMode, ...withoutFlag } = monoInput;
  assert.equal(variantsMode, false);
  assert.deepEqual(deletions(partnerMultiQuote(), withoutFlag), {});
  assert.deepEqual(deletions(partnerMultiQuote(), { ...withoutFlag, variantsMode: 'false' }), {});
  assert.deepEqual(deletions(partnerMultiQuote(), null), {});
});

run('toujours plusieurs variantes : rien n’est retiré', () => {
  const multiPayload = { ...partnerMultiQuote().payload };
  assert.deepEqual(deletions(partnerMultiQuote(), { client: {}, variants: [{}, {}] }, multiPayload), {});
  assert.deepEqual(deletions(partnerMultiQuote(), monoInput, multiPayload), {});
});

run('contenu vide ou devis en base sans variantes : rien n’est retiré', () => {
  assert.deepEqual(deletions(partnerMultiQuote(), monoInput, { cartItems: [] }), {});
  assert.deepEqual(deletions({ status: 'draft', payload: { ...monoPayload } }, monoInput), {});
  assert.deepEqual(deletions(null, monoInput), {});
});

run('devis partenaire signé (verrouillé) : rien n’est retiré', () => {
  const signed = [
    { ...partnerMultiQuote(), status: 'signed' },
    { ...partnerMultiQuote(), signatureWorkflow: { status: 'signed', signedAt: '2026-12-02' } },
    { ...partnerMultiQuote(), signatureWorkflow: { signedAt: '2026-12-02' } },
  ];
  for (const quote of signed) assert.deepEqual(deletions(quote, monoInput), {});
});

run('devis partenaire facturé (invoicingSigned) : rien n’est retiré', () => {
  assert.deepEqual(deletions({ ...partnerMultiQuote(), invoicingSigned: { v: 1 } }, monoInput), {});
});

run('enregistrement partiel (prix hors standard rejoué, suivi, commission) : rien n’est retiré', () => {
  // Recalcul après prix hors standard : saisie rejouée depuis le dossier, sans variantsMode.
  const replay = storedPartnerInput({ client: {}, input: { dossier: {}, details: {} } });
  assert.equal(replay.variantsMode, undefined);
  assert.deepEqual(deletions(partnerMultiQuote(), replay), {});
  // Suivi et commission : écritures partielles du dossier, sans saisie ni payload.
  for (const partial of [{ 'followUp.acompte': '2026-12-14' }, { commissionPaidAt: null }]) {
    assert.deepEqual(deletions(partnerMultiQuote(), partial, partial.payload), {});
  }
});
