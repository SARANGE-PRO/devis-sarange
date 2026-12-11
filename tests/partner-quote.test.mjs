// Devis d'un dossier partenaire : les lignes fabriquées pour le devis SARANGE
// doivent retomber EXACTEMENT (au centime) sur le calcul du moteur, quels que
// soient la pose, les accessoires, l'évacuation et la remise.
//
// À lancer avec le chargeur d'alias :
//   node --import ./tests/helpers/register-alias.mjs tests/partner-quote.test.mjs
//
// Modèle SYNTHÉTIQUE (dépôt public : aucun coût ni taux réel ici).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { computePartnerDossier, toPartnerView } = await import('../lib/partner/partner-pricing.mjs');
const {
  applySpecialPrices,
  buildPartnerCartItems,
  buildPartnerQuoteSettings,
  computePartnerEvacuation,
  getPartnerClientIssues,
  pdfTotalsMatch,
  sanitizePartnerClient,
  sanitizePartnerQuoteDetails,
} = await import('../lib/partner/partner-quote.mjs');
const { buildPartnerVoletDrawingItem } = await import('../lib/partner/partner-volet-drawing.mjs');
const { computeQuoteTotals } = await import('../lib/quote-totals.mjs');
const { getPaymentPlanValidation } = await import('../lib/quote-settings.mjs');
const { buildQuoteDraftRecord } = await import('../lib/quote-cloud.js');
const { WASTE_FACTORS, WASTE_PRICE_PER_KG } = await import('../lib/products.js');
const { resolveContractType } = await import('../lib/line-nature.mjs');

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

/** Dossier complet → lignes du devis, comme le serveur (partner-quote-service). */
const buildQuote = (dossier, rawDetails = {}) => {
  const details = sanitizePartnerQuoteDetails(rawDetails, dossier.volets.map((volet) => volet.id));
  const evacuation =
    dossier.withPose && details.removeOldShutters
      ? computePartnerEvacuation({ volets: dossier.volets, kgPerM2: WASTE_FACTORS.volets, pricePerKg: WASTE_PRICE_PER_KG })
      : null;
  const priced = computePartnerDossier({
    tarif,
    model,
    dossier: {
      ...dossier,
      extras: evacuation?.amountHt > 0 ? [{ kind: 'evacuation', amountHt: evacuation.amountHt }] : [],
    },
  });
  const pricing = toPartnerView(priced);
  const cartItems = buildPartnerCartItems({ pricing, details, evacuation });
  return { pricing, cartItems, evacuation, totals: computeQuoteTotals(cartItems, pricing.totals.vatRate) };
};

const assertSameTotals = ({ pricing, totals }, label) => {
  assert.equal(totals.totalHT, pricing.totals.ht, `${label} : HT`);
  assert.equal(totals.tva, pricing.totals.vat, `${label} : TVA`);
  assert.equal(totals.totalTTC, pricing.totals.ttc, `${label} : TTC`);
  assert.ok(pdfTotalsMatch(pricing, { totalHT: totals.totalHT, totalTTC: totals.totalTTC }), label);
};

const SCENARIOS = [
  ['fourniture seule, un volet', { withPose: false, volets: [{ id: 'a', widthMm: 600, heightMm: 800, quantity: 1 }] }],
  [
    'fourniture seule, plusieurs tailles, accessoires',
    {
      withPose: false,
      volets: [
        { id: 'a', widthMm: 1180, heightMm: 1390, quantity: 2 },
        { id: 'b', widthMm: 2400, heightMm: 2200, quantity: 1, color: 'ral-7016' },
      ],
      accessories: [{ id: 'box-rollappx', quantity: 1 }, { id: 'telecommande-5', quantity: 2 }],
    },
  ],
  ['avec pose, TVA 10 %', { withPose: true, vatRate: 10, volets: [{ id: 'a', widthMm: 1200, heightMm: 1400, quantity: 3 }] }],
  [
    'avec pose, remise libre, accessoire',
    {
      withPose: true,
      vatRate: 10,
      discountPercent: 1.5,
      volets: [
        { id: 'a', widthMm: 1000, heightMm: 1200, quantity: 4 },
        { id: 'b', widthMm: 1600, heightMm: 2150, quantity: 2 },
      ],
      accessories: [{ id: 'telecommande-16-horloge', quantity: 1 }],
    },
  ],
  [
    'avec pose, remise forcée confirmée, prix relevé par le partenaire',
    {
      withPose: true,
      vatRate: 20,
      discountPercent: 7,
      forcedDiscountConfirmed: true,
      volets: [{ id: 'a', widthMm: 800, heightMm: 1000, quantity: 7, unitPriceHt: 420 }],
    },
  ],
];

for (const [label, dossier] of SCENARIOS) {
  run(`totaux du devis = moteur : ${label}`, () => {
    const quote = buildQuote(dossier);
    assert.ok(quote.pricing.status.canSend, `${label} : dossier envoyable`);
    assertSameTotals(quote, label);
  });
}

run('évacuation des anciens volets : au poids, avec pose seulement, hors commission', () => {
  const dossier = { withPose: true, vatRate: 10, volets: [{ id: 'a', widthMm: 1200, heightMm: 1400, quantity: 3 }] };
  const without = buildQuote(dossier);
  const withEvacuation = buildQuote(dossier, { removeOldShutters: true });
  // 1,2 × 1,4 × 3 = 5,04 m² × 12 kg/m² = 60,48 kg × 0,18 €/kg = 10,89 €
  assert.equal(withEvacuation.evacuation.amountHt, 10.89);
  assertSameTotals(withEvacuation, 'avec évacuation');
  assert.equal(withEvacuation.pricing.totals.ht, without.pricing.totals.ht + 10.89);
  assert.equal(withEvacuation.pricing.partner.amount, without.pricing.partner.amount, 'gain partenaire inchangé');
  const line = withEvacuation.cartItems.find((item) => item.productId === 'gestion-dechets');
  assert.ok(line && /anciens volets/.test(line.customDescription));
  // Fourniture seule : pas d'évacuation, même demandée.
  const supply = buildQuote({ ...dossier, withPose: false }, { removeOldShutters: true });
  assert.equal(supply.evacuation, null);
  assert.ok(!supply.cartItems.some((item) => item.productId === 'gestion-dechets'));
});

run('lignes : volet décrit, pose en sous-ligne, remise en ligne négative', () => {
  const { cartItems, pricing } = buildQuote(
    {
      withPose: true,
      vatRate: 10,
      discountPercent: 1,
      volets: [{ id: 'a', widthMm: 1200, heightMm: 1400, quantity: 2 }],
      accessories: [{ id: 'box-rollappx', quantity: 1 }],
    },
    { volets: { a: { room: 'Chambre parents', poseType: 'sous-linteau' } } }
  );
  const [volet, box, discount] = cartItems;
  assert.equal(volet.productId, 'custom-product');
  assert.equal(volet.customPrice, pricing.lines[0].unitHt);
  assert.equal(volet.includePose, true);
  assert.equal(volet.customPoseHt, pricing.pose.perVoletHt);
  assert.match(volet.customDescription, /Chambre parents/);
  assert.match(volet.customDescription, /1 200 × 1 400 mm/);
  assert.match(volet.customDescription, /GAPOSA \d+ Nm/);
  assert.match(volet.customDescription, /sous linteau/);
  // Marque dans le détail seulement ; ni taille de coffre ni reprise des cotes.
  assert.equal(volet.productLabel, 'Volet roulant solaire – Chambre parents');
  assert.equal(volet.customDescription.split('\n')[0].includes('GAPOSA'), false);
  assert.match(volet.customDescription, /Coffre aluminium à pan coupé/);
  assert.doesNotMatch(volet.customDescription, /Coffre \d|relevées|SARANGE avant/);
  // Schéma du volet dessiné au PDF : article « volet solaire » équivalent.
  assert.deepEqual(buildPartnerVoletDrawingItem(volet), {
    sheetName: 'Volet Filaire',
    width: 1200,
    height: 1400,
    options: { productId: 'volet-solaire', svgColor: '#FFFFFF' },
  });
  assert.equal(buildPartnerVoletDrawingItem(box), null);
  assert.equal(box.customImage, '/products/volets/box-domotique-gaposa-rollappx.webp');
  assert.equal(box.includePose, false);
  assert.equal(discount.productId, 'remise-commerciale');
  assert.equal(discount.customPrice, pricing.totals.discountHt);
  // Rien du moteur interne ne passe dans le devis.
  const text = JSON.stringify(cartItems).toLowerCase();
  for (const forbidden of ['materialcost', '"cost"', 'interne', 'contribution', 'partner"']) {
    assert.ok(!text.includes(forbidden), `le devis contient ${forbidden}`);
  }
});

run('enregistrement : le devis normalisé garde les mêmes totaux, contrat et règlement attendus', () => {
  const supply = buildQuote({ withPose: false, volets: [{ id: 'a', widthMm: 1200, heightMm: 1400, quantity: 1 }] });
  const pose = buildQuote({ withPose: true, vatRate: 10, volets: [{ id: 'a', widthMm: 1200, heightMm: 1400, quantity: 1 }] });
  for (const [quote, withPose, contract, mode] of [
    [supply, false, 'FOURNITURE_SEULE', 'fullPrepaid'],
    [pose, true, 'AVEC_POSE', 'fabricationPose'],
  ]) {
    const settings = buildPartnerQuoteSettings({ withPose });
    const record = buildQuoteDraftRecord({
      title: 'Partenaire · Test',
      clientData: sanitizePartnerClient({ nom: 'Client test' }),
      cartItems: quote.cartItems,
      tvaRate: quote.pricing.totals.vatRate,
      currentStep: 3,
      quoteSettings: settings,
      status: 'draft',
    });
    const totals = computeQuoteTotals(record.payload.cartItems, record.payload.tvaRate);
    assert.equal(totals.totalTTC, quote.pricing.totals.ttc);
    assert.equal(resolveContractType(record.payload.cartItems), contract);
    assert.equal(record.payload.quoteSettings.paymentMode, mode);
    assert.equal(record.payload.clientData.clientType, 'PARTICULIER');
    if (withPose) assert.ok(getPaymentPlanValidation(settings, totals, record.payload.cartItems).isValid);
  }
  assert.equal(buildPartnerQuoteSettings({ withPose: true, fabricationPoseValid: false }).paymentMode, 'standard');
});

run('fiche client : champs bornés, type explicite, contrôles avant envoi', () => {
  const client = sanitizePartnerClient({
    clientType: 'hack',
    nom: '  Martin ',
    email: 'Marie.Martin@Example.COM ',
    memeAdresseChantier: true,
    adresseChantier: 'ignorée',
    admin: true,
  });
  assert.equal(client.clientType, 'PARTICULIER');
  assert.equal(client.nom, 'Martin');
  assert.equal(client.email, 'marie.martin@example.com');
  assert.equal(client.adresseChantier, '');
  assert.equal('admin' in client, false);
  assert.deepEqual(getPartnerClientIssues(client), []);
  assert.deepEqual(getPartnerClientIssues(client, { forSending: true }), ['Adresse du client incomplète.']);
  assert.deepEqual(getPartnerClientIssues(sanitizePartnerClient({})), ['Nom du client manquant.']);
  assert.match(
    getPartnerClientIssues(sanitizePartnerClient({ nom: 'X', email: 'pas-un-mail' }), { forSending: true })[0],
    /pas valide/
  );
});

run('teinte hors standard : enregistrable en estimation, jamais envoyable', () => {
  const { pricing, cartItems } = buildQuote({
    withPose: false,
    volets: [{ id: 'a', widthMm: 1200, heightMm: 1400, quantity: 1, color: 'autre' }],
  });
  assert.equal(pricing.status.canSend, false);
  assert.ok(pricing.status.issues.some((issue) => issue.code === 'price-pending'));
  assert.match(cartItems[0].customDescription, /prix estimatif/);
});

run('teinte hors standard : prix SARANGE appliqué seulement si teinte « autre » et mêmes cotes', () => {
  const special = { a: { publicTtc: 900, widthMm: 1200, heightMm: 1400 } };
  const base = { id: 'a', widthMm: 1200, heightMm: 1400, quantity: 1, color: 'autre' };
  assert.equal(applySpecialPrices([base], special)[0].specialColorPublicTtc, 900);
  // Cotes modifiées après validation : le prix ne vaut plus, retour en attente.
  assert.equal('specialColorPublicTtc' in applySpecialPrices([{ ...base, widthMm: 1300 }], special)[0], false);
  assert.equal('specialColorPublicTtc' in applySpecialPrices([{ ...base, color: 'blanc' }], special)[0], false);
  // Un prix envoyé par le navigateur est toujours retiré.
  assert.equal('specialColorPublicTtc' in applySpecialPrices([{ ...base, specialColorPublicTtc: 1 }], {})[0], false);
});

run('devis à 5,5 % avec pose : totaux du devis = moteur', () => {
  const quote = buildQuote(
    { withPose: true, vatRate: 5.5, volets: [{ id: 'a', widthMm: 1200, heightMm: 1400, quantity: 2 }] },
    { removeOldShutters: true }
  );
  assert.equal(quote.pricing.totals.vatRate, 5.5);
  assertSameTotals(quote, '5,5 %');
});
