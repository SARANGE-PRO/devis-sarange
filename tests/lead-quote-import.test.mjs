// Import d'une demande du configurateur du site en lignes de panier.
//
// À lancer avec le chargeur d'alias :
//   node --import ./tests/helpers/register-alias.mjs tests/lead-quote-import.test.mjs
//
// Les lignes produites doivent être celles que le sélecteur de produits
// aurait fabriquées au bureau (prix de grille, vitrage, coloration, options
// sur le vantail principal, volet lié en ligne séparée, box domotique) ; tout ce qui ne
// se devine pas reste une note ou une ligne libre à chiffrer.
import assert from 'node:assert/strict';

const {
  attachLeadPhotos,
  buildLeadCartItems,
  RADIO_BOX_NOTE,
  buildLeadQuoteTitle,
  colorStateFromLead,
  leadIncludesPose,
  leadPhotoCount,
  principalSashIndex,
  stableStringify,
} = await import('../lib/lead-quote-import.mjs');
const { calculateItemPrice, getCompositeFramePricing, normalizeCompositeFrame } = await import('../lib/products.js');
const { computeQuoteTotals } = await import('../lib/quote-totals.mjs');
const { buildQuoteDraftRecord } = await import('../lib/quote-cloud.js');
const { buildPanelSelections } = await import('../lib/panel-selections.mjs');
const { generateDesignation } = await import('../lib/designation-generator.js');
const { panelPlusValueHT } = await import('../lib/door-panel-pricing.mjs');

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

// Une demande telle que le site la produit (payload.js, buildProject).
const fenetre = (over = {}) => ({
  familleId: 'fenetre',
  quantity: 2,
  title: 'Fenêtre, 2 vantaux, pvc, blanc, 120 × 125 cm',
  productId: 'fenetre-2v',
  glazingId: 'rg-vi01-pvc',
  colorOptionId: 'blanc',
  couleur: 'Blanc 9016',
  widthMm: 1200,
  heightMm: 1250,
  horsCatalogue: false,
  notes: [],
  options: { oscilloBattant: false, grilleVentilation: false, cintre: false, petitsBois: false, petitsBoisH: 0, petitsBoisV: 0, petitsBoisType: null, petitsBoisCouleur: null },
  photoCount: 0,
  ...over,
});
const project = (items, pose = 'Fourniture + Pose SARANGE') => ({ version: 1, leadId: 'abc123', source: 'configurateur', items, pose });

run('une fenetre ordinaire devient une ligne catalogue au prix de grille, posee, vitrage standard', () => {
  const [item] = buildLeadCartItems(project([fenetre()]), { now: 1 });
  assert.equal(item.id, 'lead-1-1');
  assert.equal(item.productId, 'fenetre-2v');
  assert.equal(item.sheetName, 'Fenêtre 2V');
  assert.equal(item.quantity, 2);
  assert.equal(item.unitPrice, 498);
  assert.equal(item.billedWidthCm, 120);
  assert.equal(item.billedHeightCm, 125);
  assert.equal(item.includePose, true);
  assert.equal(item.colorOption.id, 'blanc');
  assert.equal(item.glazingOption.id, 'rg-vi01-pvc');
  assert.equal(item.glazingOption.isBaseIncluded, true);
  assert.deepEqual(item.sashOptions, {});
  assert.equal(item.voletMonobloc, false);
  assert.equal(item.petitsBoisH, 0);
  assert.equal(item.showThermalData, true);
  assert.ok(Number.isFinite(item.thermalUw), 'Uw calculé comme au bureau');
  assert.match(item.marketingBase, /Profiles PVC Schuco 70 mm/);
  assert.equal(item.marketingFinition, 'Finition : Blanc');
  assert.equal(item.leadTitle, 'Fenêtre, 2 vantaux, pvc, blanc, 120 × 125 cm');
  assert.deepEqual(item.leadNotes, []);
  // Le calcul de prix du bureau accepte la ligne telle quelle.
  const calc = calculateItemPrice(item);
  assert.ok(calc.totalLine > 0);
  assert.equal(calc.posePrice, 250);
});

run('options, vitrage acoustique, couleur, petits bois et volet lie : les memes champs que le formulaire', () => {
  const [item, volet] = buildLeadCartItems(
    project([
      fenetre({
        productId: 'fenetre-2v-alu',
        glazingId: 'rg-vi21-alu',
        colorOptionId: 'coloration-2f',
        couleur: 'Gris 7016 2 faces',
        options: { oscilloBattant: true, grilleVentilation: true, cintre: false, petitsBois: true, petitsBoisH: 2, petitsBoisV: 1, petitsBoisType: '26x8-teinte-hors-standard', petitsBoisCouleur: 'gris anthracite' },
        voletLie: { manoeuvre: 'SOLAIRE', label: 'Solaire' },
        notes: ['volet avec la fenêtre : monobloc ou séparé, à trancher au bureau'],
      }),
    ])
  );
  assert.equal(item.productId, 'fenetre-2v-alu');
  assert.equal(item.material, 'alu');
  assert.equal(item.showThermalData, false);
  assert.equal(item.glazingOption.id, 'rg-vi21-alu');
  assert.equal(item.colorOption.id, 'coloration-2f');
  assert.equal(item.rawColorState.color2fType, 'standard_7016');
  assert.equal(item.marketingFinition, 'Finition : Gris 7016 2 faces');
  assert.equal(item.svgColor, '#4A4A4A');
  // OB et grille sur le vantail principal (celui de la poignée) seulement.
  assert.deepEqual(item.sashOptions, { 1: { ob: true, vent: true } });
  assert.deepEqual([item.petitsBoisH, item.petitsBoisV, item.petitsBoisType], [2, 1, '26x8-teinte-hors-standard']);
  // Volet demandé avec la fenêtre : jamais monobloc d'office, mais une ligne
  // « Volet roulant » séparée juste après, aux cotes et à la couleur de la fenêtre.
  assert.equal(item.voletMonobloc, false);
  assert.equal(item.voletMonoblocManoeuvre, 'manuel');
  assert.ok(item.leadNotes.some((n) => /ligne « Volet roulant » séparée/.test(n)));
  assert.ok(!item.leadNotes.some((n) => /à trancher/.test(n)), 'la note du site « monobloc ou séparé » disparaît');
  assert.equal(volet.productId, 'volet-solaire');
  assert.equal(volet.sheetName, 'Volet Filaire');
  assert.equal(volet.quantity, 2);
  assert.equal(volet.widthMm, 1200);
  assert.equal(volet.heightMm, 1250);
  assert.equal(volet.colorOption.id, 'coloration-2f');
  assert.equal(volet.marketingFinition, 'Finition : Gris Anthracite RAL 7016');
  assert.equal(volet.includePose, true);
  assert.ok(volet.unitPrice > 0);
  assert.ok(volet.leadNotes.some((n) => /Couleur reprise de la fenêtre/.test(n)));
  assert.match(volet.leadTitle, /^Volet roulant avec la fenêtre : /);
  assert.equal(volet.leadId, 'abc123');
  assert.deepEqual(volet.leadPhotos, []);
  // Pas de grille alu pour ces cotes : la ligne existe, à 0, et le dit.
  assert.equal(item.unitPrice, 0);
  assert.ok(item.leadNotes.some((n) => /à chiffrer|hors grille/.test(n)));
});

run('volet lie : couleur exterieure d une bicoloration, manoeuvre absente = manuel, fenetre bois en ligne libre garde son volet', () => {
  const [, chene] = buildLeadCartItems(
    project([fenetre({ colorOptionId: 'bicoloration', couleur: 'Blanc 9016 int / Chêne doré ext', voletLie: { manoeuvre: null, label: null } })])
  );
  assert.equal(chene.productId, 'volet-manuel');
  assert.equal(chene.colorOption.id, 'coloration-2f');
  assert.equal(chene.rawColorState.color2fType, 'standard_chene');
  assert.ok(chene.leadNotes.some((n) => /volet manuel par défaut/.test(n)));
  const items = buildLeadCartItems(
    project([fenetre({ productId: 'custom-product', horsCatalogue: true, designation: 'Fenêtre bois 2 vantaux', voletLie: { manoeuvre: 'FILAIRE' } })])
  );
  assert.equal(items.length, 2);
  assert.equal(items[0].productId, 'custom-product');
  assert.equal(items[1].productId, 'volet-filaire');
  assert.equal(items[1].colorOption.id, 'blanc');
  // Un volet seul du site n'en engendre pas un second.
  const seul = buildLeadCartItems(
    project([{ familleId: 'volet-roulant', quantity: 1, title: 'Volet', productId: 'volet-radio', colorOptionId: 'blanc', widthMm: 1000, heightMm: 1400, notes: [] }])
  );
  assert.equal(seul.length, 1);
});

run('sans cotes, la ligne existe a 0 avec une note ; hors grille, le tarif de repli est signale', () => {
  const [sans] = buildLeadCartItems(project([fenetre({ widthMm: undefined, heightMm: undefined, notes: ['cotes à relever sur place'] })]));
  assert.equal(sans.unitPrice, 0);
  assert.equal(sans.widthMm, 0);
  assert.ok(sans.leadNotes.some((n) => /Cotes à relever/.test(n)));
  assert.equal(sans.thermalUw, null);
  const [hors] = buildLeadCartItems(project([fenetre({ widthMm: 3200, heightMm: 1250 })]));
  assert.equal(hors.outOfGridPricing, true);
  assert.ok(hors.unitPrice > 0);
  assert.ok(hors.leadNotes.some((n) => /hors grille/.test(n)));
});

run('porte d entree avec tierce : le produit « Porte + tierce », composé porte + fixe, panneau du site repris, pose porte', () => {
  const porte = {
    familleId: 'porte-entree', quantity: 1, title: "Porte d'entrée, mixte pvc / alu, panneau REVA 62, 90 × 215 cm, + tierce 40 cm",
    productId: 'porte-reno', glazingId: null, colorOptionId: 'coloration-2f', couleur: 'Gris Anthracite (RAL 7016) - 2 faces',
    widthMm: 900, heightMm: 2150, horsCatalogue: false, panneau: 'REVA 62, Gris Anthracite (RAL 7016) - 2 faces',
    options: { tierce: true, tierceWidthMm: 400, imposte: false, imposteHeightMm: 0 },
    notes: ['grille rénovation par défaut, à confirmer', 'tierce de 400 mm'],
  };
  const [item] = buildLeadCartItems(project([porte]), { now: 7 });
  assert.equal(item.productId, 'porte-tierce');
  assert.equal(item.isComposite, true);
  assert.equal(item.id, 'lead-7-1');
  assert.deepEqual(item.doorComposite, { doorWidthMm: 900, doorHeightMm: 2150, tierceWidthMm: 400, imposteHeightMm: 0, tierceSide: 'right' });
  assert.equal(item.widthMm, 1300);
  assert.equal(item.heightMm, 2150);
  // Prix : celui du composé (porte 1027 + panneau décoratif, tierce fixe 400 x 2150 à 259, coloration +10 %).
  assert.equal(item.unitPrice, getCompositeFramePricing(normalizeCompositeFrame(item.compositeFrame)).totalPrice);
  assert.ok(item.unitPrice > 1027 * 1.1 + 259);
  const [porteSeule] = buildLeadCartItems(project([{ ...porte, options: { tierce: false, tierceWidthMm: 0, imposte: false, imposteHeightMm: 0 } }]));
  assert.equal(porteSeule.productId, 'porte-reno');
  assert.ok(item.unitPrice > calculateItemPrice(porteSeule).unitPriceWithOptions);
  assert.equal(item.colorOption.id, 'coloration-2f');
  // Demande antérieure (libellé seul) : le panneau est quand même repris.
  assert.equal(item.panneauDecoratif, true);
  assert.equal(item.panelChoice.panelName, 'REVA 62');
  assert.equal(item.panelChoice.couleur, 'Gris Anthracite (RAL 7016) - 2 faces');
  // REVA 62 est premium : la plus-value du sélecteur est reprise pour la signature.
  assert.equal(item.panelChoice.plusValueTotaleHT, panelPlusValueHT('REVA 62'));
  assert.ok(item.panelChoice.plusValueTotaleHT > 0);
  assert.equal('plusValueInconnue' in item.panelChoice, false);
  assert.ok(item.leadNotes.some((n) => /Panneau choisi sur le site : REVA 62/.test(n)));
  assert.ok(item.leadNotes.some((n) => /tierce de 400 mm/.test(n)));
  assert.ok(item.leadNotes.some((n) => /Tierce placée à droite/.test(n)));
  assert.ok(!item.leadNotes.some((n) => /grille rénovation/.test(n)), 'une seule grille porte : la mention du site disparaît');
  assert.equal(calculateItemPrice(item).posePrice, 400);
  // La porte du composé est une porte à panneau : présélectionnée à la
  // signature, nommée dans la désignation de porte avec sa tierce.
  const [selection] = buildPanelSelections([item]);
  assert.equal(selection.preset.panelName, 'REVA 62');
  assert.match(selection.lineId, /^lead-7-1:/);
  const designation = generateDesignation(item);
  assert.match(designation, /^Porte d'entrée Hybride Premium \(Aluminium \/ PVC\) avec tierce\n/);
  assert.match(designation, /Tierce fixe à droite 400 x 2150 mm/);
  assert.match(designation, /Panneau REVA 62/);
  // La ligne survit à la normalisation du devis.
  const record = buildQuoteDraftRecord({ title: 'x', clientData: { nom: 'a' }, cartItems: [item], tvaRate: 10, currentStep: 2 });
  assert.equal(record.payload.cartItems[0].doorComposite.tierceWidthMm, 400);
  assert.equal(record.payload.cartItems[0].compositeFrame.version, 2);
});

run('porte d entree : imposte sans cote (proportion par défaut et note), tierce et imposte, alu, porte sans cotes, hors grille', () => {
  const base = { familleId: 'porte-entree', quantity: 2, title: 'Porte', productId: 'porte-reno-alu', glazingId: null, colorOptionId: 'blanc', couleur: 'blanc', widthMm: 900, heightMm: 2150, horsCatalogue: false, notes: [] };
  const [imposte] = buildLeadCartItems(project([{ ...base, options: { tierce: false, tierceWidthMm: 0, imposte: true, imposteHeightMm: 0 } }]));
  assert.equal(imposte.productId, 'porte-imposte-alu');
  assert.equal(imposte.material, 'alu');
  assert.equal(imposte.quantity, 2);
  assert.deepEqual(imposte.doorComposite, { doorWidthMm: 900, doorHeightMm: 2150, tierceWidthMm: 0, imposteHeightMm: 300, tierceSide: null });
  assert.equal(imposte.heightMm, 2450);
  assert.ok(imposte.leadNotes.some((n) => /Hauteur de l'imposte à relever \(300 mm par défaut\)/.test(n)));
  assert.equal(imposte.panneauDecoratif, false);
  assert.equal(imposte.showThermalData, false);
  const [both] = buildLeadCartItems(project([{ ...base, productId: 'porte-reno', options: { tierce: true, tierceWidthMm: 350, imposte: true, imposteHeightMm: 250 } }]));
  assert.equal(both.productId, 'porte-tierce-imposte');
  assert.equal(both.widthMm, 1250);
  assert.equal(both.heightMm, 2400);
  assert.ok(both.unitPrice > 0);
  assert.equal(both.includePose, true);
  // Sans cotes de porte : porte seule à 0, avec une note pour passer sur le bon produit après métré.
  const [sans] = buildLeadCartItems(project([{ ...base, productId: 'porte-reno', widthMm: undefined, heightMm: undefined, options: { tierce: true, tierceWidthMm: 400, imposte: false, imposteHeightMm: 0 } }]));
  assert.equal(sans.productId, 'porte-reno');
  assert.equal(sans.isComposite, undefined);
  assert.equal(sans.unitPrice, 0);
  assert.ok(sans.leadNotes.some((n) => /Tierce \/ imposte demandée/.test(n)));
  assert.ok(sans.leadNotes.some((n) => /Cotes à relever/.test(n)));
  // Hors grille (porte de 1200 de large) : tarif de repli signalé, comme pour la porte seule.
  const [hors] = buildLeadCartItems(project([{ ...base, productId: 'porte-reno', widthMm: 1200, options: { tierce: true, tierceWidthMm: 400, imposte: false, imposteHeightMm: 0 } }]));
  assert.equal(hors.productId, 'porte-tierce');
  assert.equal(hors.outOfGridPricing, true);
  assert.ok(hors.unitPrice > 0);
  assert.ok(hors.leadNotes.some((n) => /hors grille/.test(n)));
});

run('porte d entree : le choix complet du sélecteur arrive pré-sélectionné à la signature', () => {
  const [item] = buildLeadCartItems(
    project([
      {
        familleId: 'porte-entree', quantity: 1, title: "Porte d'entrée, panneau ELA 01, 90 × 215 cm",
        productId: 'porte-reno', glazingId: null, colorOptionId: 'coloration-2f', couleur: 'Gris Anthracite (RAL 7016) - 2 faces',
        widthMm: 900, heightMm: 2150, horsCatalogue: false, panneau: 'ELA 01, Gris Anthracite (RAL 7016) - 2 faces',
        panneauChoix: { gamme: 'ELA', panelName: 'ELA 01', panelRef: 'ela01', image: 'ELA_01.jpg', croisillonChoisi: '', couleurChoisie: 'Gris Anthracite (RAL 7016) - 2 faces', legendeVitrage: 'Vitrage sablé', plusValueTotaleHT: 120 },
        options: { tierce: false, tierceWidthMm: 0, imposte: false, imposteHeightMm: 0 },
        notes: [],
      },
    ])
  );
  assert.equal(item.panneauDecoratif, true);
  assert.deepEqual(item.panelChoice, {
    gamme: 'ELA', panelName: 'ELA 01', panelRef: 'ela01', image: 'ELA_01.jpg', croisillon: '',
    couleur: 'Gris Anthracite (RAL 7016) - 2 faces', legendeVitrage: 'Vitrage sablé',
    // ELA 01 est le modèle inclus : aucune plus-value, quel que soit le montant reçu.
    plusValueTotaleHT: 0,
  });
  // La page de signature le reçoit en `preset` : le client n'a rien à rechoisir.
  const [selection] = buildPanelSelections([item]);
  assert.equal(selection.lineId, item.id);
  assert.equal(selection.preset.panelName, 'ELA 01');
  assert.equal(selection.preset.image, 'ELA_01.jpg');
  // Et la désignation nomme le panneau au lieu de « Modèle de panneau au choix ».
  const designation = generateDesignation(item);
  assert.ok(/Panneau ELA 01/.test(designation), designation);
  assert.ok(!/au choix/.test(designation));
});

run('porte d entree sans panneau choisi : vitrée, rien de pré-sélectionné', () => {
  const [item] = buildLeadCartItems(
    project([
      {
        familleId: 'porte-entree', quantity: 1, title: "Porte d'entrée, pvc, blanc, 90 × 215 cm",
        productId: 'porte-reno', glazingId: null, colorOptionId: 'blanc', couleur: 'blanc',
        widthMm: 900, heightMm: 2150, horsCatalogue: false,
        options: { tierce: false, tierceWidthMm: 0, imposte: false, imposteHeightMm: 0 }, notes: [],
      },
    ])
  );
  assert.equal(item.panneauDecoratif, false);
  assert.equal(item.panelChoice, undefined);
  assert.ok(item.glazingOption);
  assert.deepEqual(buildPanelSelections([item]), []);
});

run('volet seul : grille Volet Filaire, couleur volet, et la box domotique GAPOSA pour un solaire, une seule fois', () => {
  const volet = { familleId: 'volet-roulant', quantity: 2, title: 'Volet roulant, solaire, gris 7016, 120 × 140 cm, + pilotage smartphone', productId: 'volet-solaire', glazingId: null, colorOptionId: 'coloration-2f', couleur: 'Gris 7016', widthMm: 1200, heightMm: 1400, horsCatalogue: false, notes: [], extraLines: ['volet-box-domotique'] };
  const items = buildLeadCartItems(project([volet, { ...volet, extraLines: ['volet-box-domotique'] }]));
  assert.equal(items.length, 3);
  assert.equal(items[0].productId, 'volet-solaire');
  assert.equal(items[0].sheetName, 'Volet Filaire');
  assert.equal(items[0].colorOption.id, 'coloration-2f');
  assert.equal(items[0].colorOption.surcharge, 0.1);
  assert.equal(items[0].glazingOption, null);
  assert.ok(items[0].unitPrice > 0);
  assert.equal(items[0].marketingFinition, 'Finition : Gris Anthracite RAL 7016');
  const box = items[2];
  assert.equal(box.productId, 'volet-box-domotique');
  assert.equal(box.productVariantId, 'box_domotique_gaposa_rollappx');
  assert.equal(box.unitPrice, 179);
  assert.equal(box.hasDimensions, false);
});

run('box demandée avec des volets radio : pas de ligne METAHome (RX Wi-Fi déjà connecté), une note sur le volet', () => {
  const radio = buildLeadCartItems(project([fenetre({ voletLie: { manoeuvre: 'RADIO' }, extraLines: ['volet-box-domotique'] })]));
  assert.equal(radio.length, 2);
  assert.equal(radio[1].productId, 'volet-radio');
  assert.ok(radio[1].leadNotes.includes(RADIO_BOX_NOTE));
  assert.ok(!radio.some((item) => item.productId === 'volet-box-domotique'));
  const seul = buildLeadCartItems(project([{ familleId: 'volet-roulant', quantity: 1, title: 'Volet roulant, radio', productId: 'volet-radio', colorOptionId: 'blanc', widthMm: 1000, heightMm: 1400, notes: [], extraLines: ['volet-box-domotique'] }]));
  assert.equal(seul.length, 1);
  assert.ok(seul[0].leadNotes.includes(RADIO_BOX_NOTE));
  // Radio et solaire : la box GAPOSA pour le solaire, la note sur le radio.
  const mixte = buildLeadCartItems(
    project([
      fenetre({ voletLie: { manoeuvre: 'RADIO' }, extraLines: ['volet-box-domotique'] }),
      { familleId: 'volet-roulant', quantity: 1, title: 'Volet roulant, solaire', productId: 'volet-solaire', colorOptionId: 'blanc', widthMm: 1000, heightMm: 1400, notes: [], extraLines: ['volet-box-domotique'] },
    ])
  );
  const boxes = mixte.filter((item) => item.productId === 'volet-box-domotique');
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].productVariantId, 'box_domotique_gaposa_rollappx');
  assert.ok(mixte[1].leadNotes.includes(RADIO_BOX_NOTE));
  assert.ok(!mixte[2].leadNotes.includes(RADIO_BOX_NOTE));
});

run('velux : la ligne libre pre-remplie du configurateur Velux, avec sa reference et sa thermique', () => {
  const [item] = buildLeadCartItems(
    project([{ familleId: 'velux', quantity: 1, title: 'Fenêtre de toit, rotation, MK04', productId: 'velux-configurateur', horsCatalogue: false, velux: { opening: 'rotation', finish: 'bois-vernis', sizeCode: 'MK04', range: 'standard', flashing: 'edw', accessory: 'aucun' }, notes: [], photoCount: 1 }])
  );
  assert.equal(item.productId, 'custom-product');
  assert.match(item.productLabel, /^Velux GGL MK04 \(78x98\)/);
  assert.match(item.customDescription, /Type d'ouverture : Rotation/);
  assert.equal(item.widthMm, 780);
  assert.equal(item.veluxRange, 'standard');
  assert.equal(item.customPrice, 0);
  assert.ok(item.leadNotes.includes('Prix HT à saisir'));
  // Taille inconnue : ligne libre à compléter, rien d'inventé.
  const [flou] = buildLeadCartItems(project([{ familleId: 'velux', quantity: 1, title: 'Fenêtre de toit', productId: 'velux-configurateur', velux: { opening: 'rotation', sizeCode: '?' }, notes: [] }]));
  assert.match(flou.productLabel, /à compléter/);
});

run('garage, veranda, reparation : lignes libres a 0, la designation sur le PDF, la phrase et les notes pour le bureau', () => {
  const items = buildLeadCartItems(
    project([
      { familleId: 'porte-garage', quantity: 1, title: 'Porte de garage, sectionnelle plafond, blanc, 240 × 200 cm', productId: 'custom-product', horsCatalogue: true, designation: 'Porte de garage · Sectionnelle plafond · Oui, avec télécommande · Rainuré', widthMm: 2400, heightMm: 2000, notes: ['Porte de garage : chiffrage sur devis, hors grille'] },
      { familleId: 'reparation', quantity: 1, title: 'Réparation, volet roulant, lames ou tablier', productId: 'piece-tabliers-lames', horsCatalogue: false, designation: 'Dépannage · Volet roulant · Lames ou tablier · lame cassée', notes: [] },
    ])
  );
  assert.equal(items[0].productId, 'custom-product');
  assert.equal(items[0].customDescription, 'Porte de garage · Sectionnelle plafond · Oui, avec télécommande · Rainuré');
  assert.equal(items[0].customHasDimensions, true);
  assert.equal(items[0].widthMm, 2400);
  assert.equal(items[0].unitPrice, 0);
  assert.equal(items[0].includePose, false);
  assert.ok(items[0].leadNotes.includes('Prix HT à saisir'));
  assert.equal(items[1].productId, 'custom-product');
  assert.ok(items[1].leadNotes.some((n) => /Pièce détachée/.test(n)));
  assert.equal(calculateItemPrice(items[0]).totalLine, 0);
});

run('la demande complete fait un devis brouillon valide pour l app, avec son titre et ses totaux', () => {
  const p = project([fenetre(), { familleId: 'volet-roulant', quantity: 1, title: 'Volet roulant, radio', productId: 'volet-radio', colorOptionId: 'blanc', widthMm: 1000, heightMm: 1400, notes: [], extraLines: ['volet-box-domotique'] }], 'Fourniture seule');
  assert.equal(leadIncludesPose(p), false);
  const cartItems = buildLeadCartItems(p);
  assert.equal(cartItems[0].includePose, false);
  const clientData = { nom: 'Martin', prenom: 'Marie', email: 'marie@exemple.fr', telephone: '0612345678', adresse: '4 rue des Pins', codePostal: '77550', ville: 'Moissy-Cramayel' };
  const record = buildQuoteDraftRecord({ title: buildLeadQuoteTitle(clientData), clientData: { ...clientData, savedClientId: 'client-1' }, cartItems, tvaRate: 10, currentStep: 2, status: 'draft' });
  assert.equal(record.title, 'Site · Marie Martin');
  assert.equal(record.status, 'draft');
  assert.equal(record.productCount, 2, 'volet radio : pas de ligne box');
  assert.equal(record.clientId, 'client-1');
  assert.equal(record.payload.cartItems.length, 2);
  assert.equal(record.totalHT, computeQuoteTotals(cartItems, 10).totalHT);
  assert.ok(record.totalHT > 0);
  // Les notes du site survivent à la normalisation du devis.
  assert.deepEqual(record.payload.cartItems[0].leadNotes, []);
  assert.equal(record.payload.cartItems[0].leadTitle, 'Fenêtre, 2 vantaux, pvc, blanc, 120 × 125 cm');
  assert.equal(leadPhotoCount(project([fenetre({ photoCount: 2 }), fenetre({ photoCount: 1 })])), 3);
});

run('photos : identifiant du projet sur chaque ligne, rattachement par ligne ou toutes sur la premiere', () => {
  const lp = (n) => `lp_${String(n).repeat(32)}`;
  const items = buildLeadCartItems(
    project([
      fenetre({ photoCount: 2, photos: [{ uploadId: lp('a'), name: 'salon.jpg' }, { uploadId: 'pas-un-id' }] }),
      fenetre({ photoCount: 0 }),
      { familleId: 'volet-roulant', quantity: 1, title: 'Volet', productId: 'volet-solaire', colorOptionId: 'blanc', widthMm: 1000, heightMm: 1400, notes: [], extraLines: ['volet-box-domotique'] },
    ]),
    { leadId: 'f60ad61c-1154-47a5-a887-fb4397f14ea4' }
  );
  assert.ok(items.every((item) => item.leadId === 'f60ad61c-1154-47a5-a887-fb4397f14ea4'));
  assert.deepEqual(items[0].leadPhotos, [lp('a')]);
  assert.ok(items[0].leadNotes.some((n) => /1 photo\(s\) non transmise/.test(n)));
  assert.deepEqual(items[1].leadPhotos, []);
  assert.deepEqual(items[3].leadPhotos, [], 'la box aussi porte le leadId et une liste vide');
  // Storage connait a, b et c : a reste sur sa ligne, b et c (orphelines) s'affichent sur la premiere ligne.
  const stored = [{ uploadId: lp('a') }, { uploadId: lp('b') }, { uploadId: lp('c') }];
  assert.deepEqual(attachLeadPhotos(items, stored), { known: 1, orphans: 2 });
  assert.equal(items[0].leadShowAllPhotos, true);
  assert.equal(items[1].leadShowAllPhotos, undefined);
  // Une photo annoncee par le site mais absente de Storage disparait de la ligne.
  const absent = buildLeadCartItems(project([fenetre({ photoCount: 1, photos: [{ uploadId: lp('d') }] })]), { leadId: 'abc12345' });
  assert.deepEqual(attachLeadPhotos(absent, []), { known: 0, orphans: 0 });
  assert.deepEqual(absent[0].leadPhotos, []);
  assert.equal(absent[0].leadShowAllPhotos, undefined);
  // Sans correspondance du tout, la premiere ligne montre tout et le dit.
  const none = buildLeadCartItems(project([fenetre({ photoCount: 2 })]), { leadId: 'abc12345' });
  attachLeadPhotos(none, stored);
  assert.equal(none[0].leadShowAllPhotos, true);
  assert.ok(none[0].leadNotes.some((n) => /3 photo\(s\) de la demande/.test(n)));
  // La ligne survit a la normalisation du devis avec ses champs photo.
  const record = buildQuoteDraftRecord({ title: 'x', clientData: { nom: 'a' }, cartItems: items, tvaRate: 10, currentStep: 2 });
  assert.equal(record.payload.cartItems[0].leadId, 'f60ad61c-1154-47a5-a887-fb4397f14ea4');
  assert.deepEqual(record.payload.cartItems[0].leadPhotos, [lp('a')]);
});

run('vantail principal, etat de couleur et empreinte stable', () => {
  assert.equal(principalSashIndex('Fenêtre 1V', 800, 1000), 0);
  assert.equal(principalSashIndex('Fenêtre 2V', 1200, 1250), 1);
  assert.equal(principalSashIndex('Fenêtre 2V+1F', 1800, 1250), 2);
  assert.equal(principalSashIndex('Porte Entrée RENO', 900, 2150), 0);
  assert.equal(colorStateFromLead('bicoloration', 'Blanc 9016 int / Chêne doré ext').bicoType, 'standard_chene');
  assert.equal(colorStateFromLead('coloration-2f', 'Noir 2100 sablé').customColor2fText, 'Noir 2100 sablé');
  assert.equal(colorStateFromLead('coloration-2f', 'autre : bleu canard').customColor2fText, 'bleu canard');
  assert.equal(colorStateFromLead('blanc', 'Blanc 9016').color2fType, 'standard_7016');
  assert.equal(stableStringify({ b: 1, a: [{ d: 2, c: 3 }] }), stableStringify({ a: [{ c: 3, d: 2 }], b: 1 }));
  assert.notEqual(stableStringify({ a: 1 }), stableStringify({ a: 2 }));
});

console.log('\nTous les tests lead-quote-import passent.');
