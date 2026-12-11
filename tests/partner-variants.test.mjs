// Variantes d'un devis partenaire : saisie reçue, variante qui fait foi,
// saisie stockée rejouée (duplication, recalcul).
import assert from 'node:assert/strict';

import {
  PARTNER_MAX_VARIANTS,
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
