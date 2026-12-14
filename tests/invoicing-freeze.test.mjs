// Lignes facturables figées à la signature (lib/invoicing-freeze.mjs).
//   node --import ./tests/helpers/register-alias.mjs tests/invoicing-freeze.test.mjs
import assert from 'node:assert/strict';

const { buildInvoicingSnapshot } = await import('../lib/invoicing-snapshot.js');
const { hasCurrentSignedInvoicing, invoicingPatchFor, isQuoteSigned, signedInvoicingFrom, signedTotalTTCCentsOf, toIso } = await import('../lib/invoicing-freeze.mjs');

const item = (id, unitPrice, extra = {}) => ({ id, productId: 'fenetre-2v', sheetName: 'Fenêtre 2V', productLabel: 'Fenêtre 2 vantaux', widthMm: 1400, heightMm: 1350, unitPrice, quantity: 1, includePose: false, remise: 0, ...extra });
const mono = {
  id: 'q1',
  quoteNumber: 'D2026-0042',
  quoteIssuedAt: { toDate: () => new Date('2026-11-02T10:00:00.000Z') },
  payload: { clientData: { nom: 'DUPONT' }, cartItems: [item('a', 900), item('b', 600, { includePose: true })], tvaRate: 10, quoteSettings: {} },
};
const NOW = '2026-12-13T10:00:00.000Z';

assert.equal(toIso(mono.quoteIssuedAt), '2026-11-02T10:00:00.000Z');
assert.equal(toIso({ _seconds: 1 }), '1970-01-01T00:00:01.000Z');
assert.equal(toIso(null), '');

// --- Devis non signé : `invoicing` seulement --------------------------------
const draft = invoicingPatchFor(mono, buildInvoicingSnapshot, { now: NOW });
assert.ok(draft.patch.invoicing.v, 'lignes calculées');
assert.equal(draft.patch.invoicingSigned, undefined, 'rien de figé sans signature');
assert.equal(isQuoteSigned(mono), false);
const total = Object.values(draft.invoicing.variants)[0].totalTTCCents;
assert.ok(total > 0);

// --- Signature : lignes figées, liées à la session, au centime du TTC signé ---
const signed = { ...mono, status: 'signed', signatureWorkflow: { status: 'signed', sessionId: 'sess-1', signedAt: { toDate: () => new Date('2026-11-05T09:00:00.000Z') }, totalTTC: total / 100 } };
assert.equal(signedTotalTTCCentsOf(signed), total);
const atSignature = invoicingPatchFor(signed, buildInvoicingSnapshot, { atSignature: true, now: NOW });
const frozen = atSignature.patch.invoicingSigned;
assert.equal(frozen.v, 1);
assert.equal(frozen.sessionId, 'sess-1');
assert.equal(frozen.signedAt, '2026-11-05T09:00:00.000Z');
assert.equal(frozen.frozenAt, NOW);
assert.equal(frozen.source, 'signature');
assert.equal(frozen.signedTotalTTCCents, total);
assert.equal(frozen.matchesSignedTotal, true);
assert.deepEqual(Object.keys(frozen.variants), [frozen.variantId]);
assert.deepEqual(frozen.variants[frozen.variantId], atSignature.invoicing.variants[frozen.variantId], 'mêmes lignes que le calcul');
// Firestore refuse `undefined` : rien de tel dans ce qui est écrit.
assert.doesNotThrow(() => JSON.stringify(atSignature.patch, (key, value) => { if (value === undefined) throw new Error(`undefined : ${key}`); return value; }));

// --- Déjà figé pour cette signature : on n'y touche plus ---------------------
const withFrozen = { ...signed, invoicingSigned: frozen };
assert.equal(hasCurrentSignedInvoicing(withFrozen), true);
// Les prix ont bougé depuis (catalogue, réenregistrement) : `invoicing` suit, les lignes signées restent.
const drifted = { ...withFrozen, payload: { ...withFrozen.payload, cartItems: [item('a', 950), item('b', 600, { includePose: true })] } };
const later = invoicingPatchFor(drifted, buildInvoicingSnapshot, { now: '2027-01-01T00:00:00.000Z' });
assert.equal(later.patch.invoicingSigned, undefined, 'lignes signées jamais refigées');
assert.deepEqual(later.invoicingSigned, frozen);
assert.notEqual(Object.values(later.invoicing.variants)[0].totalTTCCents, total, '`invoicing` suit le dernier calcul');

// --- Reprise d'un devis signé avant ce mécanisme -----------------------------
// Les lignes retombent sur le TTC signé : figées (source « reprise »).
const reprise = invoicingPatchFor(signed, buildInvoicingSnapshot, { now: NOW });
assert.equal(reprise.patch.invoicingSigned.source, 'reprise');
assert.equal(reprise.patch.invoicingSigned.matchesSignedTotal, true);
// Elles n'y retombent pas (prix recalculés depuis) : rien n'est figé, la facturation le signalera.
const mismatch = invoicingPatchFor({ ...signed, signatureWorkflow: { ...signed.signatureWorkflow, totalTTC: total / 100 + 50 } }, buildInvoicingSnapshot, { now: NOW });
assert.equal(mismatch.patch.invoicingSigned, undefined);
assert.ok(mismatch.patch.invoicing.v);
// À la signature même, l'écart est gardé et signalé (le contenu est celui qui vient d'être signé).
const forced = invoicingPatchFor({ ...signed, signatureWorkflow: { ...signed.signatureWorkflow, totalTTC: total / 100 + 50 } }, buildInvoicingSnapshot, { atSignature: true, now: NOW });
assert.equal(forced.patch.invoicingSigned.matchesSignedTotal, false);
assert.equal(hasCurrentSignedInvoicing({ ...signed, invoicingSigned: forced.patch.invoicingSigned }), false, 'un figement en écart ne compte pas');

// --- Nouvelle signature (devis renvoyé puis resigné) : refigé ------------------
const resigned = { ...withFrozen, signatureWorkflow: { ...signed.signatureWorkflow, sessionId: 'sess-2' } };
assert.equal(hasCurrentSignedInvoicing(resigned), false);
assert.equal(invoicingPatchFor(resigned, buildInvoicingSnapshot, { atSignature: true, now: NOW }).patch.invoicingSigned.sessionId, 'sess-2');

// --- Variantes : seule la variante retenue est figée -------------------------
const multi = {
  ...mono,
  status: 'signed',
  payload: {
    clientData: { nom: 'DUPONT' },
    variantsMode: true,
    activeVariantId: 'v1',
    variants: [
      { id: 'v1', name: 'PVC', cartItems: [item('a', 900)], tvaRate: 10, quoteSettings: {} },
      { id: 'v2', name: 'Alu', cartItems: [item('b', 1500)], tvaRate: 10, quoteSettings: {} },
    ],
  },
};
const all = buildInvoicingSnapshot({ ...multi, quoteIssuedAt: '2026-11-02T10:00:00.000Z', signatureWorkflow: {} });
assert.deepEqual(Object.keys(all.variants).sort(), ['v1', 'v2']);
const v2Total = all.variants.v2.totalTTCCents;
const multiSigned = { ...multi, signatureWorkflow: { status: 'signed', sessionId: 'sess-3', selectedVariantId: 'v2', selectedVariantTotalTTC: v2Total / 100, totalTTC: 1 } };
assert.equal(signedTotalTTCCentsOf(multiSigned), v2Total, 'TTC de la variante retenue');
const multiFrozen = invoicingPatchFor(multiSigned, buildInvoicingSnapshot, { atSignature: true, now: NOW }).patch.invoicingSigned;
assert.equal(multiFrozen.variantId, 'v2');
assert.deepEqual(Object.keys(multiFrozen.variants), ['v2']);
assert.equal(multiFrozen.matchesSignedTotal, true);
// Variante retenue inconnue sur un devis à plusieurs variantes : rien à figer.
assert.equal(signedInvoicingFrom(all, { ...multi, signatureWorkflow: { status: 'signed', sessionId: 's' } }), null);

// --- Devis vide : rien ---------------------------------------------------------
const empty = invoicingPatchFor({ id: 'q0', payload: { cartItems: [] } }, buildInvoicingSnapshot);
assert.equal(empty.patch, null);

console.log('invoicing-freeze.test.mjs : OK');

// --- Conditions de prix du jour de la signature --------------------------------
// Le catalogue du compte (coefficient produit, tarif de pose) n'est pas celui
// par défaut : le calcul serveur par défaut tombe à côté du TTC signé, celui
// aux conditions du compte retombe au centime et c'est lui qui est figé.
const { runWithCatalogue } = await import('../lib/catalogue-scope.js');
const { getCataloguePricing } = await import('../lib/catalogue-pricing.js');
const { getCatalogueCoefficients } = await import('../lib/catalogue-coefficients.js');
const compte = { id: 'compte', catalogue: { coefficients: { 'fenetre-2v': 1.1 }, pricing: { posePrices: { menuiserie: 280 } } } };
const defaut = { id: 'defaut', catalogue: {} };
const accountTotal = Object.values(buildInvoicingSnapshot({ ...mono, quoteIssuedAt: '' }, compte).variants)[0].totalTTCCents;
assert.notEqual(accountTotal, total, 'le catalogue du compte change le prix');
assert.equal(getCataloguePricing().posePrices.menuiserie, 250, 'catalogue par défaut remis après le calcul');
assert.deepEqual(getCatalogueCoefficients(), {}, 'coefficients par défaut remis après le calcul');
// Un calcul à la fois : ni imbriqué, ni asynchrone ; catalogue remis même après une erreur.
assert.throws(() => runWithCatalogue(compte.catalogue, () => { throw new Error('calcul'); }), /calcul/);
assert.equal(getCataloguePricing().posePrices.menuiserie, 250, 'remis même après une erreur');
assert.throws(() => runWithCatalogue(compte.catalogue, () => runWithCatalogue(defaut.catalogue, () => 1)), /imbriqué/);
assert.throws(() => runWithCatalogue(compte.catalogue, async () => 1), /asynchrone/);
assert.equal(runWithCatalogue(compte.catalogue, () => getCataloguePricing().posePrices.menuiserie), 280);
assert.equal(getCataloguePricing().posePrices.menuiserie, 250);

const signedOnAccount = { ...mono, status: 'signed', signatureWorkflow: { status: 'signed', sessionId: 'sess-9', totalTTC: accountTotal / 100 } };
// Le compte retombe sur le TTC signé : figé, et ses lignes deviennent `invoicing`.
const onAccount = invoicingPatchFor(signedOnAccount, buildInvoicingSnapshot, { now: NOW, conditions: [compte, defaut] });
assert.equal(onAccount.patch.invoicingSigned.conditions, 'compte');
assert.equal(onAccount.patch.invoicingSigned.matchesSignedTotal, true);
assert.equal(onAccount.patch.invoicing.conditions, 'compte');
assert.equal(onAccount.patch.invoicing.computedBy, 'serveur');
assert.equal(onAccount.signedCheck.matched, true);
assert.deepEqual(onAccount.signedCheck.attempts.map((attempt) => attempt.gapCents), [0]);
// Défaut d'abord : l'écart est vu, puis le compte retombe.
const viaDefault = invoicingPatchFor(signedOnAccount, buildInvoicingSnapshot, { now: NOW, conditions: [defaut, compte] });
assert.equal(viaDefault.patch.invoicingSigned.conditions, 'compte');
assert.deepEqual(viaDefault.signedCheck.attempts.map((attempt) => attempt.conditions), ['defaut', 'compte']);
assert.equal(viaDefault.signedCheck.attempts[0].gapCents, total - accountTotal);
assert.equal(viaDefault.signedCheck.attempts[0].matches, false);
// Aucune condition ne retombe : rien de figé, l'écart de chaque essai est rendu.
const offTotal = { ...signedOnAccount, signatureWorkflow: { ...signedOnAccount.signatureWorkflow, totalTTC: 1234.56 } };
const nowhere = invoicingPatchFor(offTotal, buildInvoicingSnapshot, { now: NOW, conditions: [compte, defaut] });
assert.equal(nowhere.patch.invoicingSigned, undefined);
assert.equal(nowhere.signedCheck.matched, false);
assert.deepEqual(nowhere.signedCheck.attempts.map((attempt) => attempt.gapCents), [accountTotal - 123456, total - 123456]);
assert.equal(nowhere.patch.invoicing.conditions, 'compte', 'sans calcul du poste : calcul serveur, premier catalogue');

// Lignes calculées par un POSTE (champ `invoicing`).
const posteInvoicing = { ...buildInvoicingSnapshot({ ...mono, quoteIssuedAt: '' }, compte), computedBy: 'poste' };
delete posteInvoicing.conditions;
const enregistrement = { id: 'enregistrement', snapshot: posteInvoicing };
// Elles retombent : figées, avant le catalogue du compte, et le devis les garde.
const fromSaved = invoicingPatchFor({ ...signedOnAccount, invoicing: posteInvoicing }, buildInvoicingSnapshot, { now: NOW, conditions: [enregistrement, compte, defaut] });
assert.equal(fromSaved.patch.invoicingSigned.conditions, 'enregistrement');
assert.equal(fromSaved.patch.invoicingSigned.matchesSignedTotal, true);
assert.equal(fromSaved.patch.invoicing, undefined, 'le calcul du poste reste sur le devis');
assert.equal(fromSaved.invoicing, posteInvoicing);
assert.equal(fromSaved.signedCheck.attempts.length, 1);
// Ni elles ni le serveur ne retombent : le calcul du poste n'est JAMAIS écrasé.
const kept = invoicingPatchFor({ ...offTotal, invoicing: posteInvoicing }, buildInvoicingSnapshot, { now: NOW, conditions: [enregistrement, compte, defaut] });
assert.equal(kept.patch, null, 'rien à écrire');
assert.equal(kept.invoicing, posteInvoicing);
assert.equal(kept.signedCheck.matched, false);
assert.deepEqual(kept.signedCheck.attempts.map((attempt) => attempt.conditions), ['enregistrement', 'compte', 'defaut']);
// Elles ne retombent pas mais le compte si : le calcul vérifié remplace celui du poste.
const stalePoste = { ...posteInvoicing, variants: Object.fromEntries(Object.entries(posteInvoicing.variants).map(([id, variant]) => [id, { ...variant, totalTTCCents: variant.totalTTCCents + 500 }])) };
const replaced = invoicingPatchFor({ ...signedOnAccount, invoicing: stalePoste }, buildInvoicingSnapshot, { now: NOW, conditions: [{ id: 'enregistrement', snapshot: stalePoste }, compte, defaut] });
assert.equal(replaced.patch.invoicingSigned.conditions, 'compte');
assert.equal(replaced.patch.invoicing.conditions, 'compte');
// Devis non signé : le calcul du poste n'est pas remplacé par un calcul serveur.
assert.equal(invoicingPatchFor({ ...mono, invoicing: posteInvoicing }, buildInvoicingSnapshot, { now: NOW, conditions: [compte] }).patch, null);
// Un ancien calcul SERVEUR, lui, est remis à jour.
const serverOld = { ...posteInvoicing, computedBy: 'serveur' };
assert.ok(invoicingPatchFor({ ...mono, invoicing: serverOld }, buildInvoicingSnapshot, { now: NOW, conditions: [compte] }).patch.invoicing);
// À la signature, sans aucune condition qui retombe : la première est figée, signalée.
const atSigNowhere = invoicingPatchFor(offTotal, buildInvoicingSnapshot, { atSignature: true, now: NOW, conditions: [compte, defaut] });
assert.equal(atSigNowhere.patch.invoicingSigned.conditions, 'compte');
assert.equal(atSigNowhere.patch.invoicingSigned.matchesSignedTotal, false);

console.log('invoicing-freeze.test.mjs (conditions) : OK');

// --- Devis à variantes envoyé et signé comme un devis simple -------------------
// Le PDF signé vient des champs racine (ici : une ligne de plus que la variante A).
const { SENT_CONTENT_VARIANT_ID, sentWithoutVariants } = await import('../lib/invoicing-freeze.mjs');
const sentRoot = [item('a', 900), item('c', 100)];
const sentMono = {
  ...multi,
  payload: { ...multi.payload, cartItems: sentRoot, tvaRate: 10, quoteSettings: {} },
};
const rootTotal = Object.values(buildInvoicingSnapshot({ ...mono, quoteIssuedAt: '', payload: { ...mono.payload, cartItems: sentRoot } }).variants)[0].totalTTCCents;
const sentSigned = { ...sentMono, signatureWorkflow: { status: 'signed', sessionId: 'sess-r', variantsMode: false, totalTTC: rootTotal / 100 } };
assert.equal(sentWithoutVariants(sentSigned), true);
assert.equal(sentWithoutVariants({ ...sentSigned, signatureWorkflow: { ...sentSigned.signatureWorkflow, variantsMode: true } }), false);
assert.equal(sentWithoutVariants(multiSigned), false, 'variante retenue : pas concerné');
const sentSnapshot = buildInvoicingSnapshot({ ...sentSigned, quoteIssuedAt: '' });
assert.deepEqual(Object.keys(sentSnapshot.variants).sort(), [SENT_CONTENT_VARIANT_ID, 'v1', 'v2'].sort());
const sentFrozen = invoicingPatchFor(sentSigned, buildInvoicingSnapshot, { now: NOW }).patch.invoicingSigned;
assert.equal(sentFrozen.variantId, SENT_CONTENT_VARIANT_ID, 'contenu envoyé retenu');
assert.equal(sentFrozen.matchesSignedTotal, true);
assert.equal(sentFrozen.variants[SENT_CONTENT_VARIANT_ID].lines.length, 2);
// Envoyé sans variantes : une variante qui retombe sur le même montant n'est
// PAS retenue (son contenu n'est pas forcément celui du PDF signé).
const v2Only = { ...sentSigned, signatureWorkflow: { ...sentSigned.signatureWorkflow, totalTTC: v2Total / 100 } };
assert.equal(invoicingPatchFor(v2Only, buildInvoicingSnapshot, { now: NOW }).patch.invoicingSigned, undefined);
// Lignes d'un poste sans l'entrée « contenu envoyé » : jamais retenues pour ce devis.
const posteVariants = { ...buildInvoicingSnapshot({ ...multi, quoteIssuedAt: '', signatureWorkflow: {} }), computedBy: 'poste' };
assert.equal(signedInvoicingFrom(posteVariants, { ...sentSigned, signatureWorkflow: { ...sentSigned.signatureWorkflow, totalTTC: v2Total / 100 } }), null);
// Envoyé avec variantes mais sans variante retenue (anciens devis) : celle qui retombe seule au centime.
const oldMulti = { ...multi, signatureWorkflow: { status: 'signed', sessionId: 'sess-o', variantsMode: true, totalTTC: v2Total / 100 } };
assert.equal(invoicingPatchFor(oldMulti, buildInvoicingSnapshot, { now: NOW }).patch.invoicingSigned.variantId, 'v2');
// Rien ne retombe : rien de figé (reprise).
assert.equal(invoicingPatchFor({ ...sentSigned, signatureWorkflow: { ...sentSigned.signatureWorkflow, totalTTC: 1 } }, buildInvoicingSnapshot, { now: NOW }).patch.invoicingSigned, undefined);
// Devis non signé : pas d'entrée « contenu envoyé ».
assert.equal(buildInvoicingSnapshot({ ...sentMono, quoteIssuedAt: '', signatureWorkflow: {} }).variants[SENT_CONTENT_VARIANT_ID], undefined);
console.log('invoicing-freeze.test.mjs (envoyé sans variantes) : OK');

// --- Chargement des conditions (lib/invoicing-conditions.js) -------------------
const { loadPricingConditions, ownerUidOfQuoteRef } = await import('../lib/invoicing-conditions.js');
const refOf = (uid) => ({ id: 'q1', parent: { id: 'quotes', parent: { id: uid, parent: { id: 'users' } } } });
let reads = 0;
const fakeDb = { doc: (path) => ({ get: async () => { reads += 1; return path === 'users/u1/catalogue/config' ? { exists: true, data: () => compte.catalogue } : { exists: false }; } }) };
assert.equal(ownerUidOfQuoteRef(refOf('u1')), 'u1');
assert.equal(ownerUidOfQuoteRef({ parent: { parent: null } }), '');
const cache = new Map();
const loaded = await loadPricingConditions(fakeDb, refOf('u1'), { catalogueSnapshot: { catalogue: { pricing: { obPrice: 35 } } }, invoicing: posteInvoicing }, { catalogueCache: cache });
assert.deepEqual(loaded.map((condition) => condition.id), ['devis', 'enregistrement', 'compte', 'defaut'], 'ordre des essais');
assert.equal(loaded[1].snapshot, posteInvoicing);
// Ancien calcul serveur : ce ne sont pas des lignes du poste.
assert.ok(!(await loadPricingConditions(fakeDb, refOf('u1'), { invoicing: { ...posteInvoicing, computedBy: 'serveur' } }, { catalogueCache: cache })).some((condition) => condition.id === 'enregistrement'));
await loadPricingConditions(fakeDb, refOf('u1'), {}, { catalogueCache: cache });
assert.equal(reads, 1, 'catalogue du compte lu une fois');
// Catalogue du devis identique à celui du compte : un seul essai.
const same = await loadPricingConditions(fakeDb, refOf('u1'), { catalogueSnapshot: { catalogue: compte.catalogue } });
assert.deepEqual(same.map((condition) => condition.id), ['devis', 'defaut']);
// Compte sans catalogue enregistré (= défaut) : défaut seul.
assert.deepEqual((await loadPricingConditions(fakeDb, refOf('u2'), {})).map((condition) => condition.id), ['defaut']);
console.log('invoicing-freeze.test.mjs (chargement) : OK');
