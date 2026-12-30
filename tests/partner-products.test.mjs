// Fenêtres, portes et volets hors solaire dans l'espace partenaire : prix de
// l'application du bureau × 0,80, pose dégressive sur le nombre total
// d'appareils, remise prise sur la part du partenaire, devis qui retombe au
// centime sur le calcul.
//
// À lancer avec le chargeur d'alias :
//   node --import ./tests/helpers/register-alias.mjs tests/partner-products.test.mjs
//
// Modèle SYNTHÉTIQUE (dépôt public : aucun coût ni taux réel ici).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const {
  PARTNER_PRODUCTS_PRICE_FACTOR,
  computePartnerProducts,
  getPartnerProductPosePrice,
  partnerProductWasteEntries,
  sanitizePartnerProductsInput,
} = await import('../lib/partner/partner-products.mjs');
const { priceOfficeProduct, priceOfficeProductsWith } = await import('../lib/partner/partner-office-products.mjs');
const { computePartnerDossier, sanitizePartnerDossierInput, toPartnerView } = await import('../lib/partner/partner-pricing.mjs');
const { buildPartnerCartItems, computePartnerEvacuation, pdfTotalsMatch } = await import('../lib/partner/partner-quote.mjs');
const { buildPartnerDrawingItem } = await import('../lib/partner/partner-volet-drawing.mjs');
const { computeQuoteTotals } = await import('../lib/quote-totals.mjs');
const { buildLeadCartItems } = await import('../lib/lead-quote-import.mjs');
const { WASTE_FACTORS, WASTE_PRICE_PER_KG, calculateItemPrice } = await import('../lib/products.js');

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

const tarif = JSON.parse(readFileSync(new URL('../data/partner/matcom-tarif.json', import.meta.url), 'utf8'));
const model = {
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

// Catalogue du bureau par défaut (aucun réglage) pour les tests de prix :
// c'est l'état du serveur en dehors de tout calcul sous catalogue.

const priced = (raw) => sanitizePartnerProductsInput(raw).map((product) => priceOfficeProduct(product));

run('saisie : options remises à zéro quand elles ne s’appliquent pas, teintes limitées', () => {
  const [fixe, porte, volet, inconnu] = sanitizePartnerProductsInput([
    { productId: 'fenetre-fixe', widthMm: 800, heightMm: 1000, quantity: 1, ob: true, lockingHandle: true, color: 'rouge' },
    { productId: 'porte-reno', doorFilling: 'deco', glazing: 'VI-11', color: 'ral-7016' },
    { productId: 'volet-radio', color: 'bicolore-7016', glazing: 'VI-03', poseType: 'facade' },
    { productId: 'veranda', widthMm: -5, quantity: 5000 },
  ]);
  assert.equal(fixe.ob, false);
  assert.equal(fixe.lockingHandle, false);
  assert.equal(fixe.color, 'blanc');
  assert.equal(porte.doorFilling, 'deco');
  assert.equal(porte.glazing, 'VI-01', 'pas de vitrage choisi sur une porte à panneau');
  assert.equal(porte.color, 'blanc', 'RAL 7016 seul : réservé aux volets');
  assert.equal(volet.color, 'blanc', 'bicolore : réservé aux menuiseries');
  assert.equal(volet.poseType, 'facade');
  assert.equal(inconnu.productId, 'fenetre-1v');
  assert.equal(inconnu.widthMm, 0);
  assert.equal(inconnu.quantity, 999);
  assert.deepEqual(sanitizePartnerDossierInput({}).products, []);
});

run('prix du bureau : même calcul que le sélecteur, catalogue appliqué, hors grille refusé', () => {
  const [fenetre] = priced([{ productId: 'fenetre-2v', widthMm: 1200, heightMm: 1250, quantity: 2, ob: true }]);
  const [officeItem] = buildLeadCartItems({
    pose: 'Fourniture seule',
    items: [{ productId: 'fenetre-2v', quantity: 1, widthMm: 1200, heightMm: 1250, colorOptionId: 'blanc', options: { oscilloBattant: true } }],
  });
  assert.equal(fenetre.officeUnitHt, calculateItemPrice(officeItem).unitPriceAfterDiscount);
  assert.match(fenetre.designation, /Fenêtre PVC 2 Vantaux/);
  assert.match(fenetre.designation, /Uw = /);
  assert.equal(fenetre.drawing.sheetName, 'Fenêtre 2V');
  assert.equal(fenetre.drawing.sashOptions[1].ob, true);

  // Bicolore 7016 : plus cher que le blanc ; dépoli dans la désignation.
  const [bico] = priced([{ productId: 'fenetre-2v', widthMm: 1200, heightMm: 1250, quantity: 1, color: 'bicolore-7016', glazing: 'VI-03' }]);
  assert.ok(bico.officeUnitHt > fenetre.officeUnitHt - 30 * 1.25);
  assert.match(bico.designation, /7016/);
  assert.match(bico.designation, /G200/);

  // Coefficient de hausse du catalogue du bureau : appliqué au prix partenaire.
  const [hausse] = priceOfficeProductsWith(
    { coefficients: { 'fenetre-2v': 1.1 } },
    sanitizePartnerProductsInput([{ productId: 'fenetre-2v', widthMm: 1200, heightMm: 1250, quantity: 2, ob: true }])
  );
  assert.ok(hausse.officeUnitHt > fenetre.officeUnitHt);
  // Le catalogue du bureau ne reste pas en place après le calcul.
  assert.equal(priced([{ productId: 'fenetre-2v', widthMm: 1200, heightMm: 1250, quantity: 2, ob: true }])[0].officeUnitHt, fenetre.officeUnitHt);

  const [horsGrille, sansCotes] = priced([
    { productId: 'fenetre-1v', widthMm: 3000, heightMm: 1250, quantity: 1 },
    { productId: 'fenetre-1v', quantity: 1 },
  ]);
  assert.equal(horsGrille.error, 'out-of-grid');
  assert.equal(sansCotes.error, 'dimensions');

  // Porte : vitrée, pleine (panneau sandwich), panneau décoratif.
  const [vitree, pleine, deco] = priced([
    { productId: 'porte-reno', widthMm: 900, heightMm: 2150, quantity: 1, doorFilling: 'vitree' },
    { productId: 'porte-reno', widthMm: 900, heightMm: 2150, quantity: 1, doorFilling: 'pleine' },
    { productId: 'porte-reno', widthMm: 900, heightMm: 2150, quantity: 1, doorFilling: 'deco' },
  ]);
  assert.match(pleine.designation, /Panneau sandwich/);
  assert.match(deco.designation, /Panneau décoratif/);
  assert.ok(deco.officeUnitHt > vitree.officeUnitHt);
  assert.equal(deco.drawing.panneauDecoratif, true);
});

run('volets chêne doré : filaire, radio et manuel, plus-value du bureau, teinte sur le devis et le schéma', () => {
  for (const productId of ['volet-filaire', 'volet-radio', 'volet-manuel']) {
    const base = { productId, widthMm: 1200, heightMm: 1000, quantity: 1 };
    const [blanc, gris, chene] = priced(['blanc', 'ral-7016', 'chene-dore'].map((color) => ({ ...base, color })));
    assert.equal(chene.color, 'chene-dore');
    assert.ok(chene.officeUnitHt > blanc.officeUnitHt);
    assert.equal(chene.officeUnitHt, gris.officeUnitHt);
    assert.match(chene.designation, /Chêne doré/);
    assert.equal(chene.drawing.svgColor, '#8B5A2B');
  }
  const [fenetre] = sanitizePartnerProductsInput([{ productId: 'fenetre-2v', color: 'chene-dore' }]);
  assert.equal(fenetre.color, 'blanc', 'chêne doré : volets seulement');
  const solaire = buildPartnerDrawingItem({ widthMm: 1200, heightMm: 1000, partnerLine: { kind: 'volet', color: 'chene-dore' } });
  assert.equal(solaire.svgColor, '#8B5A2B');
});

run('prix relevé par le partenaire : toutes teintes, jamais sous le prix SARANGE, devis au centime', () => {
  for (const color of ['blanc', 'ral-7016', 'chene-dore']) {
    const raw = { id: 'p1', productId: 'volet-radio', widthMm: 1200, heightMm: 1000, quantity: 3, color };
    const price = (unitPriceHt) =>
      computePartnerDossier({
        tarif,
        model,
        dossier: sanitizePartnerDossierInput({ withPose: true, vatRate: 10 }),
        products: priced([{ ...raw, unitPriceHt }]),
      });
    const normal = price(undefined);
    const raised = price(450.5);
    const [line] = raised.products.lines;
    assert.equal(line.publicUnitHt, normal.products.lines[0].unitHt);
    assert.equal(line.unitHt, 450.5);
    assert.equal(line.totalHt, 1351.5);
    assert.ok(raised.partner.amount > normal.partner.amount);
    assert.equal(price(1).products.lines[0].unitHt, normal.products.lines[0].unitHt, 'prix plus bas ignoré');
    const pricing = toPartnerView(raised);
    const totals = computeQuoteTotals(buildPartnerCartItems({ pricing, details: {} }), 10);
    assert.ok(pdfTotalsMatch(pricing, { totalHT: totals.totalHT, totalTTC: totals.totalTTC }));
  }
  const [vide, lettres] = sanitizePartnerProductsInput([{ unitPriceHt: '' }, { unitPriceHt: 'abc' }]);
  assert.ok(!('unitPriceHt' in vide) && !('unitPriceHt' in lettres));
});

run('pose : barème par famille, palier choisi sur le nombre total d’appareils', () => {
  assert.equal(getPartnerProductPosePrice('menuiserie', 1), 340);
  assert.equal(getPartnerProductPosePrice('menuiserie', 3), 280);
  assert.equal(getPartnerProductPosePrice('menuiserie', 12), 250);
  assert.equal(getPartnerProductPosePrice('porte', 3), 430);
  assert.equal(getPartnerProductPosePrice('porte', 10), 400);
  assert.equal(getPartnerProductPosePrice('volet', 3), 240);
  // Volets classiques = volets solaires + 50 € à chaque palier.
  tarif.poseTiers.forEach((tier) => assert.equal(getPartnerProductPosePrice('volet', tier.min), tier.priceHt + 50));
});

run('parts : avant remise ; remise prise sur la part du partenaire, bloquée à zéro', () => {
  const lines = priced([
    { productId: 'fenetre-2v', widthMm: 1200, heightMm: 1250, quantity: 2 },
    { productId: 'porte-reno', widthMm: 900, heightMm: 2150, quantity: 1 },
  ]);
  const base = { lines, withPose: true, siteCount: 3, partnerRate: 0.18, internalShares: model.internalShares, savRate: 0.02 };
  const plain = computePartnerProducts(base);
  const [fenetre, porte] = plain.lines;
  assert.equal(fenetre.unitHt, Math.round(lines[0].officeUnitHt * PARTNER_PRODUCTS_PRICE_FACTOR * 100) / 100);
  assert.equal(fenetre.poseUnitHt, 280);
  assert.equal(porte.poseUnitHt, 430);
  assert.equal(plain.units, 3);
  assert.equal(plain.beforeDiscountHt, Math.round((fenetre.totalHt + porte.totalHt + 2 * 280 + 430) * 100) / 100);
  assert.equal(plain.partner.amount, Math.round(plain.beforeDiscountHt * 0.18 * 100) / 100);

  const discounted = computePartnerProducts({ ...base, discountPercent: 10 });
  assert.equal(discounted.internal.shares[0].amount, plain.internal.shares[0].amount, 'part interne inchangée par la remise');
  assert.equal(discounted.partner.amount, Math.round((plain.partner.amount - discounted.discountHt) * 100) / 100);
  assert.equal(discounted.internal.sarangeBeforeCosts + discounted.internal.sav,
    Math.round((plain.internal.sarangeBeforeCosts + plain.internal.sav) * 100) / 100, 'SARANGE garde son montant avant SAV');
  assert.equal(discounted.partner.blocked, false);

  const tooMuch = computePartnerProducts({ ...base, discountPercent: 19 });
  assert.equal(tooMuch.partner.blocked, true);
  assert.equal(tooMuch.partner.maxDiscountPercent, 18);
  assert.ok(tooMuch.issues.some((issue) => issue.code === 'discount-blocked'));
});

const solarAndWindows = (overrides = {}) =>
  computePartnerDossier({
    tarif,
    model,
    dossier: sanitizePartnerDossierInput({
      withPose: true,
      vatRate: 5.5,
      volets: [{ id: 'v1', widthMm: 1200, heightMm: 1400, quantity: 1, color: 'blanc' }],
      products: [],
      ...overrides,
    }),
    products: priced([
      { id: 'p1', productId: 'fenetre-2v', widthMm: 1200, heightMm: 1250, quantity: 2, ob: true, room: 'Salon' },
      { id: 'p2', productId: 'volet-radio', widthMm: 1200, heightMm: 1300, quantity: 1, color: 'ral-7016' },
    ]),
  });

run('dossier mixte : palier solaire sur tout le chantier, totaux additionnés, vue partenaire sans interne', () => {
  const result = solarAndWindows();
  assert.equal(result.internal.voletCount, 1);
  assert.equal(result.internal.productCount, 3);
  assert.equal(result.internal.itemCount, 4);
  assert.equal(result.pose.tierHt, 190, 'palier 3 à 5 appareils pour le volet solaire');
  assert.equal(result.products.lines[0].poseUnitHt, 280);
  assert.equal(result.products.lines[1].poseUnitHt, 240);
  assert.equal(result.status.canSend, true);
  const view = toPartnerView(result);
  assert.equal(view.internal, undefined);
  assert.ok(!JSON.stringify(view).includes('officeUnitHt'));
  assert.ok(!JSON.stringify(view).includes('sarangeBeforeCosts'));
  assert.ok(result.internal.products.sarangeBeforeCosts > 0);
  assert.equal(result.internal.costs.productsKnown, false);

  // Sans volet solaire : devis de fenêtres seules, envoyable.
  const windowsOnly = solarAndWindows({ volets: [] });
  assert.equal(windowsOnly.internal.voletCount, 0);
  assert.equal(windowsOnly.status.canSend, true);
  assert.equal(windowsOnly.totals.ht, windowsOnly.products.soldHt);
});

run('devis : lignes et totaux au centime près, schéma des fenêtres, évacuation des menuiseries', () => {
  let checked = 0;
  for (const discountPercent of [0, 3.5, 12]) {
    for (const withPose of [false, true]) {
      const products = sanitizePartnerProductsInput([
        { id: 'p1', productId: 'fenetre-2v', widthMm: 1180, heightMm: 1240, quantity: 3, ob: true },
        { id: 'p2', productId: 'porte-reno', widthMm: 900, heightMm: 2150, quantity: 1, doorFilling: 'deco' },
      ]);
      const evacuation = withPose
        ? computePartnerEvacuation({
            volets: [{ widthMm: 1200, heightMm: 1400, quantity: 1 }],
            others: partnerProductWasteEntries(products, WASTE_FACTORS),
            kgPerM2: WASTE_FACTORS.volets,
            pricePerKg: WASTE_PRICE_PER_KG,
          })
        : null;
      const dossier = sanitizePartnerDossierInput({
        withPose,
        vatRate: 10,
        discountPercent,
        volets: [{ id: 'v1', widthMm: 1200, heightMm: 1400, quantity: 1, color: 'blanc' }],
        products,
      });
      dossier.extras = evacuation ? [{ kind: 'evacuation', amountHt: evacuation.amountHt }] : [];
      const result = computePartnerDossier({ tarif, model, dossier, products: products.map((product) => priceOfficeProduct(product)) });
      if (result.partner.needsConfirmation || result.partner.blocked) continue;
      const pricing = toPartnerView(result);
      const cartItems = buildPartnerCartItems({ pricing, details: {}, evacuation });
      const totals = computeQuoteTotals(cartItems, pricing.totals.vatRate);
      checked += 1;
      assert.ok(pdfTotalsMatch(pricing, { totalHT: totals.totalHT, totalTTC: totals.totalTTC }),
        `remise ${discountPercent} %, pose ${withPose} : ${totals.totalHT} / ${pricing.totals.ht}`);
      const window = cartItems.find((item) => item.id === 'partner-p1');
      assert.equal(window.customPrice, pricing.products.lines[0].unitHt);
      assert.match(window.customDescription, /Fenêtre PVC/);
      const drawing = buildPartnerDrawingItem(window);
      assert.equal(drawing.sheetName, 'Fenêtre 2V');
      assert.equal(drawing.widthMm, 1180);
      if (withPose) {
        assert.ok(evacuation.weightKg > 1.2 * 1.4 * WASTE_FACTORS.volets, 'menuiseries comptées dans le poids');
        assert.match(cartItems.find((item) => item.id === 'partner-evacuation').customDescription, /menuiseries/);
      }
    }
  }
  assert.ok(checked >= 4, `${checked} cas vérifiés seulement`);
});

console.log('Tous les tests des menuiseries partenaire ont reussi.');
