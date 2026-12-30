import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

import {
  computePartnerDossier,
  findTariffSize,
  getPoseTierPrice,
  getTariffBounds,
  sanitizePartnerDossierInput,
  sanitizePartnerHypotheses,
  toPartnerView,
} from '../lib/partner/partner-pricing.mjs';

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

const near = (actual, expected, tolerance = 0.01, label = '') =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label} ${actual} ≠ ${expected} (±${tolerance})`);

// La grille PUBLIQUE est versionnée ; le modèle CONFIDENTIEL ne l'est jamais
// (dépôt public) : les tests de bout en bout sur les vrais chiffres ne tournent
// que si l'extraction privée est présente sur le poste (MATCOM/, ignoré par git).
const tarif = JSON.parse(readFileSync(new URL('../data/partner/matcom-tarif.json', import.meta.url), 'utf8'));
const privateModelUrl = new URL('../MATCOM/matcom-model.private.json', import.meta.url);

// Modèle SYNTHÉTIQUE pour tester la mécanique sans dévoiler de coûts réels.
const syntheticModel = {
  hypotheses: {
    workshopHourlyCost: 10,
    workshopHoursPerUnit: 1,
    packagingPerUnit: 5,
    fixedCostPerUnit: 10,
    poseCostPerUnit: 80,
    partnerRateSupply: 0.15,
    partnerRateWithPose: 0.18,
    savRate: 0.02,
    minContributionRate: 0.12,
    minFullMarginRate: 0.08,
  },
  internalShares: [{ id: 'interne', label: 'Part interne', rate: 0.07 }],
  materialCosts: Object.fromEntries(tarif.sizes.map(([w, h]) => [`${w}x${h}`, 100 + (w * h) / 100000])),
  accessoryCosts: Object.fromEntries(tarif.accessories.map((entry) => [entry.id, 5])),
};

run('grille publique : 1 157 tailles, 7 accessoires, 5 paliers de pose, aucune donnée interne', () => {
  assert.equal(tarif.sizes.length, 1157);
  assert.equal(tarif.accessories.length, 7);
  assert.equal(tarif.poseTiers.length, 5);
  // Liste blanche : la grille publique ne contient que ces champs (aucun coût,
  // aucun prix d'achat, aucune part interne).
  assert.deepEqual(Object.keys(tarif).sort(), [
    'accessories', 'note', 'partnerId', 'poseTiers', 'sizeColumns', 'sizes', 'vatSupply', 'version',
  ]);
  assert.deepEqual(tarif.sizeColumns, ['width', 'height', 'publicTtc', 'coffreMm', 'motorNm', 'validated']);
  assert.ok(tarif.sizes.every((entry) => entry.length === 6));
  assert.ok(tarif.accessories.every((entry) => Object.keys(entry).sort().join() === 'id,label,publicTtc'));
  assert.ok(tarif.poseTiers.every((entry) => Object.keys(entry).sort().join() === 'max,min,priceHt'));
  assert.deepEqual(getTariffBounds(tarif), { minWidth: 300, maxWidth: 3700, minHeight: 300, maxHeight: 3500 });
});

run('cote tableau arrondie à la taille supérieure de la grille', () => {
  assert.deepEqual(
    [findTariffSize(tarif, 1200, 1400).width, findTariffSize(tarif, 1200, 1400).height],
    [1200, 1400]
  );
  const rounded = findTariffSize(tarif, 1151, 1301);
  assert.deepEqual([rounded.width, rounded.height], [1200, 1400]);
  // 2150 n'existe qu'en 1200 et 1600 de large.
  const tall = findTariffSize(tarif, 1180, 2120);
  assert.deepEqual([tall.width, tall.height, tall.publicTtc], [1200, 2150, 599]);
  const tallOther = findTariffSize(tarif, 1250, 2120);
  assert.deepEqual([tallOther.width, tallOther.height], [1300, 2200]);
  // Petites cotes : première taille de la grille.
  assert.equal(findTariffSize(tarif, 120, 90).publicTtc, 449);
  // Hors grille et saisies invalides.
  assert.equal(findTariffSize(tarif, 3701, 1000), null);
  assert.equal(findTariffSize(tarif, 1000, 3501), null);
  assert.equal(findTariffSize(tarif, 0, 1000), null);
  assert.equal(findTariffSize(tarif, 'abc', 1000), null);
});

run('coffre et moteur de chaque taille repris de la grille (seuil 20 Nm au poids du tablier)', () => {
  const small = findTariffSize(tarif, 600, 800);
  assert.deepEqual([small.coffreMm, small.motorNm], [150, 10]);
  const large = findTariffSize(tarif, 2400, 2200);
  assert.deepEqual([large.coffreMm, large.motorNm], [180, 20]);
  assert.equal(tarif.sizes.filter((entry) => entry[4] === 20).length, 385);
});

run('pose dégressive : 250 / 220 / 190 / 175 / 160 € HT par volet', () => {
  assert.deepEqual(
    [1, 2, 3, 5, 6, 9, 10, 25].map((count) => getPoseTierPrice(tarif, count)),
    [250, 220, 190, 190, 175, 175, 160, 160]
  );
  assert.equal(getPoseTierPrice(tarif, 0), 0);
});

// Prix unitaire HT arrondi au centime puis × quantité (règle des devis) :
// 529 € TTC = 440,83 € HT, soit 1 322,49 € HT pour trois (1 322,50 dans la
// proposition, calculée sans arrondir le prix unitaire).
run('commission au prix public : 15 % sans pose, 18 % avec pose (exemple de la proposition)', () => {
  const supply = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: { withPose: false, volets: [{ widthMm: 1200, heightMm: 1400, quantity: 3 }] },
  });
  assert.equal(supply.totals.ht, 1322.49);
  assert.equal(supply.partner.amount, 198.37);
  assert.equal(supply.totals.vat, 264.5);
  assert.equal(supply.totals.ttc, 1586.99);

  const withPose = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: { withPose: true, vatRate: 10, volets: [{ widthMm: 1200, heightMm: 1400, quantity: 3 }] },
  });
  assert.equal(withPose.pose.perVoletHt, 190);
  assert.equal(withPose.totals.ht, 1892.49);
  assert.equal(withPose.partner.amount, 340.65);
  assert.equal(withPose.totals.vatRate, 10);
});

run('prix de vente supérieur au public : le partenaire touche son taux sur le surplus', () => {
  const result = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: { volets: [{ widthMm: 1200, heightMm: 1400, quantity: 1, unitPriceHt: 500 }] },
  });
  assert.equal(result.totals.ht, 500);
  assert.equal(result.partner.amount, 75);
  assert.ok(result.partner.effectiveDiscountPercent < 0);
  assert.equal(result.partner.forced, false);
});

run('remise forcée : confirmation exigée, marge SARANGE figée, blocage au-delà de zéro', () => {
  const base = { withPose: true, volets: [{ widthMm: 1200, heightMm: 1400, quantity: 3 }] };
  const reference = computePartnerDossier({ tarif, model: syntheticModel, dossier: base });
  const max = reference.partner.maxDiscountPercent;
  assert.ok(max > 0);

  const within = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: { ...base, discountPercent: Math.max(0, max - 0.5) },
  });
  assert.equal(within.partner.forced, false);
  assert.equal(within.status.canSend, true);

  const beyond = computePartnerDossier({ tarif, model: syntheticModel, dossier: { ...base, discountPercent: max + 5 } });
  assert.equal(beyond.partner.forced, true);
  assert.equal(beyond.partner.needsConfirmation, true);
  assert.equal(beyond.status.canSend, false);
  assert.ok(beyond.partner.amount < beyond.partner.standardAmount);

  const confirmed = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: { ...base, discountPercent: max + 5, forcedDiscountConfirmed: true },
  });
  assert.equal(confirmed.status.canSend, true);
  // La marge SARANGE au-delà du maximum est la même qu'au maximum.
  const atMax = computePartnerDossier({ tarif, model: syntheticModel, dossier: { ...base, discountPercent: max } });
  near(confirmed.internal.sarange.contribution, atMax.internal.sarange.contribution, 0.6, 'marge figée');
  // Parts internes : toujours proportionnelles au CA réel.
  near(confirmed.internal.shares[0].amount, confirmed.internal.commissionBaseHt * 0.07, 0.01, 'part interne');

  const blocked = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: { ...base, discountPercent: reference.partner.maxForcedDiscountPercent + 1, forcedDiscountConfirmed: true },
  });
  assert.equal(blocked.partner.blocked, true);
  assert.equal(blocked.partner.amount, 0);
  assert.equal(blocked.status.canSend, false);
});

run('teinte hors standard : prix en attente, estimation seulement, puis prix validé par SARANGE', () => {
  const pending = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: { volets: [{ widthMm: 1000, heightMm: 1000, quantity: 1, color: 'autre' }] },
  });
  assert.equal(pending.lines[0].pricePending, true);
  assert.equal(pending.status.canSend, false);
  assert.equal(pending.status.canEstimate, true);

  const priced = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: { volets: [{ widthMm: 1000, heightMm: 1000, quantity: 1, color: 'autre', specialColorPublicTtc: 600 }] },
  });
  assert.equal(priced.lines[0].pricePending, false);
  assert.equal(priced.totals.ht, 500);
  assert.equal(priced.status.canSend, true);
});

run('chêne doré : plus-value sur la grille, envoyable, prix relevable', () => {
  const quote = (color, extra = {}) =>
    computePartnerDossier({
      tarif,
      model: syntheticModel,
      dossier: sanitizePartnerDossierInput({
        volets: [{ id: 'v', widthMm: 1200, heightMm: 1000, quantity: 2, color, ...extra }],
      }),
    });
  const blanc = quote('blanc');
  const chene = quote('chene-dore');
  const gridTtc = findTariffSize(tarif, 1200, 1000).publicTtc;
  assert.equal(chene.lines[0].color, 'chene-dore');
  assert.equal(chene.lines[0].pricePending, false);
  near(chene.lines[0].unitHt, Math.round(gridTtc * 1.15) / 1.2);
  assert.equal(chene.status.canSend, true);
  assert.ok(chene.internal.costs.volets > blanc.internal.costs.volets, 'coût majoré avec la teinte');
  assert.equal(quote('ral-7016').lines[0].unitHt, blanc.lines[0].unitHt, '7016 inchangé');

  for (const color of ['blanc', 'ral-7016', 'chene-dore']) {
    const raised = quote(color, { unitPriceHt: 700 });
    assert.equal(raised.totals.ht, 1400);
    assert.equal(raised.partner.amount, 210, '15 % du prix relevé');
  }
});

run('évacuation hors commission, livraison exclue à son coût réel', () => {
  const result = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: {
      withPose: true,
      volets: [{ widthMm: 1200, heightMm: 1400, quantity: 3 }],
      extras: [{ kind: 'evacuation', amountHt: 90 }],
    },
  });
  assert.equal(result.totals.ht, 1982.49);
  assert.equal(result.partner.amount, 340.65);
  assert.equal(result.internal.commissionBaseHt, 1892.49);

  const delivery = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: {
      volets: [{ widthMm: 1200, heightMm: 1400, quantity: 3 }],
      extras: [{ kind: 'livraison', amountHt: 80, costHt: 60 }],
    },
  });
  // 20 € de surplus de port commissionnés.
  assert.equal(delivery.internal.commissionBaseHt, 1342.49);
});

run('hors grille et quantité manquante : bloquants', () => {
  const result = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: { volets: [{ widthMm: 4000, heightMm: 1000, quantity: 1 }, { widthMm: 1000, heightMm: 1000, quantity: 0 }] },
  });
  assert.deepEqual(result.status.issues.map((issue) => issue.code).sort(), ['out-of-grid', 'quantity']);
  assert.equal(result.status.canSend, false);
  assert.equal(result.totals.ht, 0);
});

run('saisie navigateur nettoyée : bornes, TVA, prix spéciaux réservés à SARANGE', () => {
  const raw = {
    withPose: false,
    vatRate: 10,
    discountPercent: 150,
    forcedDiscountConfirmed: 'yes',
    volets: [{ widthMm: '1200', heightMm: 1400, quantity: 5000, color: 'violet', specialColorPublicTtc: 1, hack: true }],
    accessories: [{ id: 'box-rollappx', quantity: 1, cost: 0 }],
    extras: [{ kind: 'livraison', amountHt: 50, costHt: 0 }],
  };
  const partner = sanitizePartnerDossierInput(raw);
  assert.equal(partner.vatRate, 20);
  assert.equal(partner.discountPercent, 100);
  assert.equal(partner.forcedDiscountConfirmed, false);
  assert.deepEqual(
    [partner.volets[0].widthMm, partner.volets[0].quantity, partner.volets[0].color],
    [1200, 999, 'blanc']
  );
  assert.equal('specialColorPublicTtc' in partner.volets[0], false);
  assert.equal('hack' in partner.volets[0], false);
  assert.equal('cost' in partner.accessories[0], false);
  assert.equal('costHt' in partner.extras[0], false);

  const admin = sanitizePartnerDossierInput({ ...raw, withPose: true, volets: [{ ...raw.volets[0], color: 'autre' }] }, { allowSpecialPrices: true });
  assert.equal(admin.vatRate, 10);
  // 5,5 % : avec pose seulement (rénovation énergétique) ; jamais en fourniture seule.
  assert.equal(sanitizePartnerDossierInput({ ...raw, withPose: true, vatRate: 5.5 }).vatRate, 5.5);
  assert.equal(sanitizePartnerDossierInput({ ...raw, withPose: false, vatRate: 5.5 }).vatRate, 20);
  assert.equal(sanitizePartnerDossierInput({ ...raw, withPose: true, vatRate: 7 }).vatRate, 20);
  assert.equal(admin.volets[0].specialColorPublicTtc, 1);
  assert.equal(admin.extras[0].costHt, 0);
});

run('saisie nettoyée : aucun champ undefined (refusé par Firestore)', () => {
  const clean = sanitizePartnerDossierInput({
    volets: [{ widthMm: 1200, heightMm: 1400, quantity: 1 }],
    accessories: [{ id: 'box-rollappx', quantity: 1 }],
  });
  const hasUndefined = (value) =>
    value === undefined || (value && typeof value === 'object' && Object.values(value).some(hasUndefined));
  assert.equal(hasUndefined(clean), false);
  assert.equal('unitPriceHt' in clean.volets[0], false);
  assert.equal(sanitizePartnerDossierInput({ volets: [{ unitPriceHt: 99 }] }).volets[0].unitPriceHt, 99);
});

run('hypothèses modifiées par SARANGE : bornées, parts existantes seulement', () => {
  const next = sanitizePartnerHypotheses(
    { hypotheses: { partnerRateWithPose: 0.2 }, internalShares: [{ id: 'interne', rate: 0.05 }, { id: 'pirate', rate: 0.5 }] },
    syntheticModel
  );
  assert.equal(next.hypotheses.partnerRateWithPose, 0.2);
  assert.equal(next.hypotheses.savRate, 0.02);
  assert.deepEqual(next.internalShares, [{ id: 'interne', label: 'Part interne', rate: 0.05 }]);
  assert.throws(() => sanitizePartnerHypotheses({ hypotheses: { savRate: -1 } }, syntheticModel));
  assert.throws(() => sanitizePartnerHypotheses({ hypotheses: { partnerRateWithPose: 0.8 } }, syntheticModel));
});

run('vue partenaire : aucun coût, aucune part interne, aucune marge SARANGE', () => {
  const result = computePartnerDossier({
    tarif,
    model: syntheticModel,
    dossier: {
      withPose: true,
      volets: [{ widthMm: 1200, heightMm: 1400, quantity: 3 }],
      accessories: [{ id: 'box-rollappx', quantity: 1 }],
    },
  });
  const view = toPartnerView(result);
  assert.equal(view.internal, undefined);
  const text = JSON.stringify(view).toLowerCase();
  for (const forbidden of ['materialcost', '"cost"', 'interne', 'contribution', 'sarange', 'shares', 'sav']) {
    assert.ok(!text.includes(forbidden), `la vue partenaire contient ${forbidden}`);
  }
});

// Tests sur les chiffres RÉELS du modèle : ils dévoilent des marges, ils vivent
// donc hors du dépôt (MATCOM/, ignoré par git) et ne tournent que sur le poste
// qui possède l'extraction privée.
const privateTestUrl = new URL('../MATCOM/partner-pricing.private.test.mjs', import.meta.url);
if (existsSync(privateModelUrl) && existsSync(privateTestUrl)) {
  const { runPrivatePartnerTests } = await import(privateTestUrl.href);
  runPrivatePartnerTests({ run, near, tarif, model: JSON.parse(readFileSync(privateModelUrl, 'utf8')) });
} else {
  console.log('-- modèle confidentiel absent (MATCOM/) : tests sur les chiffres réels ignorés');
}

console.log('Tous les tests du moteur partenaire ont reussi.');
