/**
 * lead-quote-import.mjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Une demande du configurateur du site (`project_json`, relayée par le script
 * Google à /api/leads) devient un devis brouillon : une ligne de panier par
 * menuiserie, fabriquée EXACTEMENT comme le sélecteur de produits la fabrique
 * (components/ProductSelector.jsx, handleAddToCart), pour que le bureau ouvre
 * le devis, vérifie, ajuste et envoie, sans ressaisir.
 *
 * Ce que porte une ligne du site (src/features/configurateur/payload.js, côté
 * site) : familleId, quantity, title (la phrase du client), productId
 * (référence de ce catalogue, ou 'custom-product'), glazingId (tarif Riou),
 * colorOptionId, couleur (libellé), widthMm / heightMm, horsCatalogue,
 * designation (lignes libres), notes[], options { oscilloBattant,
 * grilleVentilation, cintre, petitsBois, petitsBoisH, petitsBoisV,
 * petitsBoisType, tierce, tierceWidthMm, imposte, imposteHeightMm }, voletLie
 * { manoeuvre }, velux { opening, finish, sizeCode, range, flashing,
 * accessory }, panneau (libellé), panneauChoix (le choix du sélecteur de
 * panneaux : gamme, panelName, panelRef, image, croisillon, couleur,
 * legendeVitrage, plusValueTotaleHT), extraLines ['volet-box-domotique'],
 * photoCount.
 *
 * Règles :
 *   - le prix vient de la grille (getPriceForMm) comme au bureau ; sans cotes
 *     ou hors grille, la ligne existe quand même, à 0 ou au tarif de repli,
 *     et une note le dit ;
 *   - une porte avec tierce et/ou imposte devient le produit préconfiguré
 *     « Porte d'entrée + tierce / imposte » (lib/door-composite.mjs), avec les
 *     cotes données ; sans cote, la proportion par défaut et une note « à
 *     relever » ; la tierce est placée à droite (vue intérieure) à confirmer ;
 *   - un volet roulant demandé avec la fenêtre (`voletLie`) devient une ligne
 *     « Volet roulant » séparée, aux cotes de la fenêtre, dans sa couleur
 *     extérieure, avec la manœuvre choisie ; la fenêtre n'est jamais passée
 *     en monobloc d'office (le bureau peut le faire depuis la fenêtre) ;
 *   - rien d'autre n'est deviné : cintrage, pièce détachée, Velux restent des
 *     notes ou des lignes libres à chiffrer ;
 *   - le panneau de porte choisi sur le site est repris tel quel : la porte
 *     devient « panneau décoratif » et porte son choix (`panelChoice`), que
 *     la page de signature présente déjà sélectionné ;
 *   - les notes du site (`leadNotes`) et la phrase du client (`leadTitle`)
 *     voyagent sur la ligne, affichées dans le panier, jamais sur le PDF.
 *
 * Module pur (imports du catalogue seulement) : testable par le runner Node
 * avec le chargeur d'alias (tests/lead-quote-import.test.mjs).
 * ─────────────────────────────────────────────────────────────────────────────
 */

import {
  COLOR_OPTIONS,
  SPARE_PART_PRODUCT_IDS,
  VOLET_COLOR_OPTIONS,
  createDefaultColorState,
  getDefaultProductVariant,
  getFallbackPriceForMm,
  getItemThermalMetrics,
  getPriceForMm,
  getProductById,
  getProductVariants,
} from '@/lib/products';
import { getDefaultGlazingId, getSelectedGlazing, isGlazedProduct } from '@/lib/glazing';
import { normalizePetitsBoisTypeId } from '@/lib/petits-bois.mjs';
import { buildMenuiserieConfig } from '@/lib/menuiserie';
import { createVeluxConfiguration, formatVeluxThermal } from '@/lib/velux-config';
import { getClientFullName } from '@/lib/client-cloud';
import { getMarketingDetails } from '@/lib/marketing-details.mjs';
import { panelPlusValueHT } from '@/lib/door-panel-pricing.mjs';
import {
  DOOR_COMPOSITE_DEFAULTS,
  buildDoorCompositeCartItem,
  describeDoorCompositeParts,
  getDoorCompositePresetId,
} from '@/lib/door-composite.mjs';

export const LEAD_SOURCE = 'configurateur';
export const BOX_DOMOTIQUE_PRODUCT_ID = 'volet-box-domotique';

const VOLET_PRODUCT_MANOEUVRE = Object.freeze({
  'volet-solaire': 'SOLAIRE',
  'volet-radio': 'RADIO',
  'volet-filaire': 'FILAIRE',
  'volet-manuel': 'MANUEL',
});

/** Manœuvre du volet lié (site) → produit « volet roulant seul » de ce catalogue. */
const LINKED_VOLET_PRODUCT = Object.freeze({
  SOLAIRE: 'volet-solaire',
  RADIO: 'volet-radio',
  FILAIRE: 'volet-filaire',
  MANUEL: 'volet-manuel',
});

/**
 * Box domotique : la marque suit la motorisation des volets demandés. Pas de
 * box pour les volets radio : leurs moteurs Cherubini RX Wi-Fi sont déjà
 * connectés (application smartphone) ; la demande reste en note sur le volet.
 */
const BOX_VARIANT_BY_MANOEUVRE = Object.freeze({
  SOLAIRE: 'box_domotique_gaposa_rollappx',
});

export const RADIO_BOX_NOTE =
  'Box domotique demandée : non ajoutée, le moteur radio Cherubini RX Wi-Fi a déjà la domotique (application smartphone)';

const toInt = (value) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};
const toQuantity = (value) => Math.max(1, Math.min(99, toInt(value) || 1));
const text = (value, max = 400) => String(value ?? '').trim().slice(0, max);
/**
 * Le panneau choisi sur le site, sous la forme des choix de la page de
 * signature (QuoteSignaturePage, PANEL_SELECTED). Les demandes antérieures
 * n'ont que le libellé « REVA 62, Gris Anthracite (RAL 7016) - 2 faces ».
 */
export const panelChoiceFromLead = (line) => {
  const label = text(line?.panneau, 160);
  const raw = line?.panneauChoix && typeof line.panneauChoix === 'object' ? line.panneauChoix : null;
  if (!raw && !label) return null;
  const [labelName, ...labelRest] = label.split(',');
  const image = text(raw?.image, 120);
  const choice = {
    gamme: text(raw?.gamme, 60),
    panelName: text(raw?.panelName, 80) || text(labelName, 80),
    panelRef: text(raw?.panelRef, 80),
    // Même filtre que normalizePanelChoices : un nom de fichier du catalogue, rien d'autre.
    image: /^[A-Za-z0-9_-]+\.(jpe?g|png)$/i.test(image) ? image : '',
    croisillon: text(raw?.croisillon ?? raw?.croisillonChoisi, 120),
    couleur: text(raw?.couleur ?? raw?.couleurChoisie, 120) || text(labelRest.join(','), 120),
    legendeVitrage: text(raw?.legendeVitrage, 160),
    // Le site ne transmet aucun montant : la plus-value du modèle est
    // recalculée comme le sélecteur (couleur du devis, donc sans supplément
    // couleur), pour que la signature l'ajoute comme pour un choix sur place.
    plusValueTotaleHT: 0,
  };
  if (!choice.panelName && !choice.panelRef) return null;
  const pv = panelPlusValueHT(choice.panelName);
  choice.plusValueTotaleHT = pv ?? (Number(raw?.plusValueTotaleHT) || 0);
  choice.plusValueInconnue = pv === null;
  return choice;
};

const notesOf = (line) =>
  (Array.isArray(line?.notes) ? line.notes : [])
    .map((note) => text(note, 200))
    // Mentions du site devenues sans objet (versions antérieures) : une seule
    // grille porte depuis le 09/11/2026, et le volet lié est toujours une
    // ligne séparée (plus de « monobloc ou séparé, à trancher »).
    .filter(
      (note) =>
        note && !/grille r[ée]novation par d[ée]faut|monobloc ou s[ée]par[ée]/i.test(note)
    );

/**
 * Note du panier sur le panneau choisi sur le site, et le choix débarrassé
 * de son indicateur interne. Partagé par la porte seule et la porte avec
 * parties fixes.
 */
const describePanelChoice = (panelChoice) => {
  const { plusValueInconnue, ...choice } = panelChoice;
  const pvText = plusValueInconnue
    ? ', modèle inconnu du sélecteur : plus-value à vérifier'
    : choice.plusValueTotaleHT > 0
      ? `, plus-value ${choice.plusValueTotaleHT.toFixed(2)} € HT ajoutée à la signature`
      : '';
  return {
    choice,
    note: `Panneau choisi sur le site : ${[choice.panelName, choice.couleur].filter(Boolean).join(', ')} (déjà sélectionné pour la signature, le client peut le changer${pvText})`,
  };
};

/**
 * Porte d'entrée avec tierce et/ou imposte : le produit préconfiguré de
 * l'onglet Portes, fabriqué comme le formulaire le fabrique
 * (buildDoorCompositeCartItem). Null sans cotes de porte : la porte seule
 * reste alors une ligne ordinaire, avec une note.
 */
const buildDoorCompositeLeadItem = (line, ctx, product) => {
  const options = line.options || {};
  const widthMm = toInt(line.widthMm);
  const heightMm = toInt(line.heightMm);
  if (!(widthMm > 0 && heightMm > 0)) return null;
  const material = product.material === 'alu' ? 'alu' : 'pvc';
  const presetId = getDoorCompositePresetId({
    tierce: Boolean(options.tierce),
    imposte: Boolean(options.imposte),
    material,
  });
  if (!presetId) return null;

  const notes = notesOf(line);
  const tierceWidthMm = options.tierce ? toInt(options.tierceWidthMm) : 0;
  const imposteHeightMm = options.imposte ? toInt(options.imposteHeightMm) : 0;
  if (options.tierce && !tierceWidthMm) {
    notes.push(`Largeur de la tierce à relever (${DOOR_COMPOSITE_DEFAULTS.tierceWidthMm} mm par défaut)`);
  }
  if (options.imposte && !imposteHeightMm) {
    notes.push(`Hauteur de l'imposte à relever (${DOOR_COMPOSITE_DEFAULTS.imposteHeightMm} mm par défaut)`);
  }

  const colorOption = COLOR_OPTIONS.find((option) => option.id === line.colorOptionId) || COLOR_OPTIONS[0];
  const rawColorState = colorStateFromLead(colorOption.id, line.couleur);

  let panelChoice = panelChoiceFromLead(line);
  const panneauDecoratif = Boolean(panelChoice);
  if (panelChoice) {
    const described = describePanelChoice(panelChoice);
    panelChoice = described.choice;
    notes.push(described.note);
  }

  let glazingId = null;
  if (!panneauDecoratif) {
    glazingId = line.glazingId && getSelectedGlazing(line.glazingId) ? line.glazingId : null;
    if (line.glazingId && !glazingId) notes.push(`Vitrage « ${line.glazingId} » inconnu : vitrage standard appliqué`);
    glazingId = glazingId || getDefaultGlazingId(material);
  }

  const built = buildDoorCompositeCartItem({
    id: ctx.id,
    productId: presetId,
    doorWidthMm: widthMm,
    doorHeightMm: heightMm,
    tierceWidthMm: tierceWidthMm || DOOR_COMPOSITE_DEFAULTS.tierceWidthMm,
    imposteHeightMm: imposteHeightMm || DOOR_COMPOSITE_DEFAULTS.imposteHeightMm,
    tierceSide: 'right',
    material,
    doorOptions: {
      panneauDecoratif,
      ...(glazingId ? { glazingId } : {}),
      openingDirection: 'standard',
      sashOptions: {},
    },
    colorOptionId: colorOption.id,
    rawColorState,
    quantity: toQuantity(line.quantity),
    includePose: ctx.includePose,
    panelChoice,
    showThermalData: material !== 'alu',
  });
  if (!built) return null;

  let { item } = built;
  const { pricing } = built;
  // Même règle que la porte seule : grille, sinon tarif de repli (hors grille),
  // sinon 0 en attendant les cotes.
  if (pricing.totalPrice === null) {
    if (pricing.forcedTotalPrice !== null) {
      item = { ...item, unitPrice: pricing.forcedTotalPrice, outOfGridPricing: true };
      notes.push('Cotes hors grille : prix de repli, à vérifier');
    } else {
      notes.push('Pas de prix en grille pour ces cotes : à chiffrer');
    }
  }
  if (tierceWidthMm) notes.push('Tierce placée à droite (vue intérieure) : à confirmer avec le client');
  notes.push(`Porte avec parties fixes : ${describeDoorCompositeParts(item.doorComposite, { withDoor: true })}`);
  if (/-cintre/.test(String(line.productId || ''))) notes.push('Forme arrondie demandée : à passer en « Formes spéciales »');

  return {
    ...item,
    leadTitle: text(line.title, 300),
    leadNotes: notes,
  };
};

/** JSON à clés triées : deux objets égaux donnent la même chaîne, quel que soit l'ordre des champs. */
export const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
};

/* ------------------------------------------------------------------------- */
/* Coloration                                                                */
/* ------------------------------------------------------------------------- */

/**
 * État de couleur du formulaire à partir de la catégorie tarifaire et du
 * libellé choisi sur le site (« Gris 7016 2 faces », « Blanc 9016 int / Chêne
 * doré ext », « Noir 2100 sablé », « autre : bleu »…).
 */
export const colorStateFromLead = (colorOptionId, couleur = '') => {
  const label = String(couleur || '').trim();
  const l = label.toLowerCase();
  if (colorOptionId === 'bicoloration') {
    if (/7016|anthracite/.test(l)) return createDefaultColorState({ bicoType: 'standard_7016' });
    if (/ch[eê]ne/.test(l)) return createDefaultColorState({ bicoType: 'standard_chene' });
    return createDefaultColorState({
      bicoType: 'custom',
      customColorIntText: 'Blanc',
      customColorExtText: label.replace(/^blanc[^/]*\/\s*/i, '').replace(/\s*ext$/i, '') || 'A definir',
    });
  }
  if (colorOptionId === 'coloration-2f') {
    if (/7016|anthracite/.test(l)) return createDefaultColorState({ color2fType: 'standard_7016' });
    if (/ch[eê]ne/.test(l)) return createDefaultColorState({ color2fType: 'standard_chene' });
    return createDefaultColorState({
      color2fType: 'custom',
      customColor2fText: label.replace(/^autre\s*:\s*/i, '') || 'A definir',
      customColor2fHex: /noir/.test(l) ? '#1A1A1A' : /anodis/.test(l) ? '#C0C0C0' : '#4A4A4A',
    });
  }
  return createDefaultColorState();
};

/* ------------------------------------------------------------------------- */
/* Lignes                                                                    */
/* ------------------------------------------------------------------------- */

/** Vantail principal (celui de la poignée) : c'est lui qui porte l'OB et la grille. */
export const principalSashIndex = (sheetName, widthMm, heightMm) => {
  const config = buildMenuiserieConfig({
    sheetName,
    width: widthMm || 1200,
    height: heightMm || 1250,
  });
  const sashes = Array.isArray(config?.sashes) ? config.sashes : [];
  const index = sashes.findIndex((sash) => sash?.handle);
  return index >= 0 ? index : 0;
};

/** Le produit « cintré » du site vise le produit de base : le cintrage se saisit au bureau (Formes spéciales). */
const baseProductId = (productId) => String(productId || '').replace(/-cintre(-alu)?$/, '$1');

const buildCustomItem = (line, ctx, extraNotes = []) => {
  const widthMm = toInt(line.widthMm);
  const heightMm = toInt(line.heightMm);
  const hasDims = widthMm > 0 && heightMm > 0;
  const designation = text(line.designation || line.title || 'Demande du site', 400);
  return {
    id: ctx.id,
    productId: 'custom-product',
    productLabel: designation.split('\n')[0].slice(0, 120),
    customDescription: designation,
    customPrice: 0,
    customImage: null,
    customHasDimensions: hasDims,
    widthMm: hasDims ? widthMm : 0,
    heightMm: hasDims ? heightMm : 0,
    repere: '',
    quantity: toQuantity(line.quantity),
    unitPrice: 0,
    includePose: false,
    customPoseHt: 0,
    remise: 0,
    netMarginWanted: 0,
    netDiscountWanted: 0,
    leadTitle: text(line.title, 300),
    leadNotes: [...extraNotes, ...notesOf(line), 'Prix HT à saisir'],
  };
};

const buildVeluxItem = (line, ctx) => {
  const selection = line.velux || {};
  const configuration = createVeluxConfiguration({
    opening: selection.opening,
    finish: selection.finish,
    sizeCode: selection.sizeCode,
    range: selection.range,
    flashing: selection.flashing,
    accessory: selection.accessory,
  });
  if (!configuration) {
    const known = ['opening', 'finish', 'sizeCode', 'range', 'flashing', 'accessory']
      .map((key) => (selection[key] && selection[key] !== '?' ? `${key} : ${selection[key]}` : null))
      .filter(Boolean);
    return buildCustomItem(
      { ...line, designation: 'Fenêtre de toit Velux (configuration à compléter)' },
      ctx,
      [`Velux : ${known.join(', ') || 'rien de précisé'}, taille à lire sur la photo de l'étiquette`]
    );
  }

  const { labels } = configuration;
  // Même description que le configurateur Velux de l'app (handleVeluxValidate).
  const detailLines = [
    configuration.designation,
    `Type d'ouverture : ${labels.opening}`,
    `Finition intérieure : ${labels.finish} (${labels.finishCommercialName})`,
    `Dimensions : ${labels.size}`,
    `Gamme : ${labels.range}`,
    `Raccord d'étanchéité : ${labels.flashing}`,
  ];
  if (configuration.accessory !== 'aucun') detailLines.push(`Équipement : ${labels.accessory}`);
  const thermalLine = formatVeluxThermal(configuration.range);
  if (thermalLine) detailLines.push(thermalLine);

  return {
    id: ctx.id,
    productId: 'custom-product',
    productLabel: configuration.designation,
    customDescription: detailLines.join('\n'),
    customPrice: 0,
    customImage: configuration.imageSrc,
    customHasDimensions: true,
    widthMm: configuration.widthCm * 10,
    heightMm: configuration.heightCm * 10,
    repere: '',
    quantity: toQuantity(line.quantity),
    unitPrice: 0,
    includePose: false,
    customPoseHt: 0,
    veluxRange: configuration.range,
    veluxPrefix: configuration.prefix,
    thermalUw: configuration.thermalUw,
    thermalSw: configuration.thermalSw,
    remise: 0,
    netMarginWanted: 0,
    netDiscountWanted: 0,
    leadTitle: text(line.title, 300),
    leadNotes: [...notesOf(line), 'Prix HT à saisir', ctx.includePose ? 'Pose demandée : prix de pose à saisir' : 'Fourniture seule'],
  };
};

const buildCatalogItem = (line, ctx) => {
  const productId = baseProductId(line.productId);
  const product = getProductById(productId);
  if (!product) {
    return buildCustomItem(line, ctx, [`Référence « ${line.productId} » inconnue du catalogue`]);
  }

  const isVolet = product.sheet.startsWith('Volet');
  const isPorte = product.sheet.startsWith('Porte Entr');
  const isAlu = product.material === 'alu' || /\bALU\b/i.test(product.sheet);
  const widthMm = toInt(line.widthMm);
  const heightMm = toInt(line.heightMm);
  const hasDims = widthMm > 0 && heightMm > 0;
  const notes = notesOf(line);

  // Porte avec tierce et/ou imposte : le produit préconfiguré, dès que la porte
  // a ses cotes (les parties fixes ont une proportion par défaut).
  const wantsDoorParts = isPorte && Boolean(line.options?.tierce || line.options?.imposte);
  if (wantsDoorParts) {
    const doorItem = buildDoorCompositeLeadItem(line, ctx, product);
    if (doorItem) return doorItem;
    notes.push('Tierce / imposte demandée : passer sur « Porte d\'entrée + tierce / imposte » une fois les cotes relevées');
  }

  // Prix : la grille, sinon le tarif de repli hors grille (double validation
  // au bureau remplacée par une note), sinon 0 en attendant les cotes.
  let priceData = hasDims ? getPriceForMm(product.sheet, heightMm, widthMm) : null;
  let outOfGridPricing = false;
  if (hasDims && !priceData) {
    priceData = getFallbackPriceForMm(product.sheet, heightMm, widthMm);
    outOfGridPricing = Boolean(priceData);
  }
  const unitPrice = Number(priceData?.price || 0);
  if (!hasDims) notes.push('Cotes à relever : prix à calculer après métré');
  else if (outOfGridPricing) notes.push('Cotes hors grille : prix de repli, à vérifier');
  else if (!unitPrice) notes.push('Pas de prix en grille pour ces cotes : à chiffrer');

  const colorOptions = isVolet ? VOLET_COLOR_OPTIONS : COLOR_OPTIONS;
  const colorOption =
    colorOptions.find((option) => option.id === line.colorOptionId) || colorOptions[0];
  const rawColorState = colorStateFromLead(colorOption.id, line.couleur);

  const options = line.options || {};
  const petitsBois =
    !isVolet && options.petitsBois
      ? {
          petitsBoisH: toInt(options.petitsBoisH),
          petitsBoisV: toInt(options.petitsBoisV),
          petitsBoisType: normalizePetitsBoisTypeId(options.petitsBoisType),
        }
      : { petitsBoisH: 0, petitsBoisV: 0, petitsBoisType: normalizePetitsBoisTypeId(undefined) };

  // Panneau choisi sur le site : la porte est « panneau décoratif », comme
  // si le bureau avait coché l'option, et garde le choix du client.
  let panelChoice = isPorte ? panelChoiceFromLead(line) : null;
  const panneauDecoratif = Boolean(panelChoice);

  // Une porte sans panneau décoratif est vitrée pour le formulaire (panneau
  // sandwich ou vitrage) : même règle qu'au bureau.
  const isGlazed = !isVolet && (isGlazedProduct(product) || (isPorte && !panneauDecoratif));
  const material = isAlu ? 'alu' : 'pvc';
  let glazingOption = null;
  if (isGlazed) {
    glazingOption = line.glazingId ? getSelectedGlazing(line.glazingId) : null;
    if (line.glazingId && !glazingOption) notes.push(`Vitrage « ${line.glazingId} » inconnu : vitrage standard appliqué`);
    if (!glazingOption) glazingOption = getSelectedGlazing(getDefaultGlazingId(material)) || null;
  }

  const sashOptions = {};
  if (!isVolet && (options.oscilloBattant || options.grilleVentilation)) {
    sashOptions[principalSashIndex(product.sheet, widthMm, heightMm)] = {
      ob: Boolean(options.oscilloBattant),
      vent: Boolean(options.grilleVentilation),
    };
  }

  // Volet demandé avec la fenêtre : ligne « Volet roulant » séparée (voir
  // buildLinkedVoletItem), la fenêtre reste sans monobloc.
  if (hasLinkedVolet(line) && !isVolet) {
    notes.push(
      'Volet roulant demandé avec la fenêtre : ligne « Volet roulant » séparée ci-dessous (monobloc possible depuis la fenêtre)'
    );
  }
  if (panelChoice) {
    const described = describePanelChoice(panelChoice);
    panelChoice = described.choice;
    notes.push(described.note);
  }
  if (/-cintre/.test(String(line.productId || ''))) notes.push('Forme arrondie demandée : à passer en « Formes spéciales »');

  const marketing = getMarketingDetails({
    product,
    colorOptionId: colorOption.id,
    colorState: rawColorState,
    hasLockingHandle: false,
    panneauDecoratif,
  });

  const item = {
    id: ctx.id,
    productId,
    productLabel: product.label,
    sheetName: product.sheet,
    material: product.material ?? null,
    widthMm,
    heightMm,
    billedHeightCm: priceData?.billedHeight ?? null,
    billedWidthCm: priceData?.billedWidth ?? null,
    quantity: toQuantity(line.quantity),
    unitPrice,
    outOfGridPricing,
    colorOption,
    ...petitsBois,
    includePose: ctx.includePose,
    posePriceOverride: null,
    remise: 0,
    netAdjustmentMode: 'margin',
    netMarginWanted: 0,
    netDiscountWanted: 0,
    panneauDecoratif,
    ...(panelChoice ? { panelChoice } : {}),
    manualUd: null,
    hasSousBassement: false,
    sousBassementHeight: 0,
    hasTraverse: false,
    traverseHeights: [],
    traverseHeight: 0,
    sashOptions,
    openingDirection: 'standard',
    glazingOption,
    glazingExtra: 0,
    marketingBase: marketing.marketingBase,
    marketingFinition: marketing.marketingFinition,
    svgColor: marketing.svgColor,
    hasLockingHandle: false,
    handleHeightMm: null,
    allegeHeightMm: null,
    voletMonobloc: false,
    voletMonoblocManoeuvre: 'manuel',
    voletMonoblocCouleur: '',
    rawColorState,
    repere: '',
    showThermalData: !isAlu,
    leadTitle: text(line.title, 300),
    leadNotes: notes,
  };
  const thermal = hasDims ? getItemThermalMetrics(item) : null;
  return {
    ...item,
    thermalUw: thermal?.thermalUw ?? null,
    thermalSw: thermal?.thermalSw ?? null,
  };
};

/** La ligne du site demande un volet roulant avec la menuiserie. */
const hasLinkedVolet = (line) => Boolean(line?.voletLie && typeof line.voletLie === 'object');

/**
 * Couleur du volet lié : celle de la fenêtre vue de l'extérieur. Blanc reste
 * blanc ; une coloration 2 faces se reporte telle quelle ; une bicoloration
 * donne la teinte extérieure (« Blanc 9016 int / Chêne doré ext » → chêne).
 */
const linkedVoletColor = (line) => {
  const colorOptionId = String(line?.colorOptionId || 'blanc');
  const couleur = String(line?.couleur || '');
  if (colorOptionId === 'bicoloration') {
    const exterior = couleur.split('/').pop().replace(/\s*ext\.?\s*$/i, '').trim();
    return { colorOptionId: 'coloration-2f', couleur: exterior || couleur };
  }
  if (colorOptionId === 'coloration-2f') return { colorOptionId, couleur };
  return { colorOptionId: 'blanc', couleur: 'Blanc' };
};

/**
 * Le volet roulant demandé avec une fenêtre du site : une ligne « Volet
 * roulant » à part (jamais un monobloc d'office), fabriquée comme un volet
 * seul du site, aux cotes de la fenêtre, dans sa couleur extérieure, avec la
 * manœuvre choisie (manuel si elle n'a pas été précisée).
 */
const buildLinkedVoletItem = (line, ctx) => {
  const manoeuvre = String(line.voletLie?.manoeuvre || '').toUpperCase();
  const productId = LINKED_VOLET_PRODUCT[manoeuvre] || 'volet-manuel';
  const color = linkedVoletColor(line);
  const notes = [
    'Volet demandé avec la fenêtre : ligne séparée, cotes de la fenêtre reprises (à vérifier au métré)',
  ];
  if (!LINKED_VOLET_PRODUCT[manoeuvre]) notes.push('Manœuvre non précisée sur le site : volet manuel par défaut');
  if (color.colorOptionId !== 'blanc') notes.push(`Couleur reprise de la fenêtre (${color.couleur}) : à confirmer`);
  return buildCatalogItem(
    {
      familleId: 'volet-roulant',
      quantity: line.quantity,
      title: `Volet roulant avec la fenêtre : ${text(line.title, 200)}`,
      productId,
      glazingId: null,
      colorOptionId: color.colorOptionId,
      couleur: color.couleur,
      widthMm: line.widthMm,
      heightMm: line.heightMm,
      horsCatalogue: false,
      notes,
    },
    ctx
  );
};

const buildBoxItem = (ctx, manoeuvre) => {
  const product = getProductById(BOX_DOMOTIQUE_PRODUCT_ID);
  if (!product) return null;
  const wantedId = BOX_VARIANT_BY_MANOEUVRE[manoeuvre];
  const variant =
    (wantedId && getProductVariants(product).find((entry) => entry.id === wantedId)) ||
    getDefaultProductVariant(product);
  if (!variant) return null;
  // Même forme qu'un produit à prix fixe ajouté au bureau (handleAddToCart).
  return {
    id: ctx.id,
    productId: product.id,
    productVariantId: variant.id,
    productLabel: variant.label,
    sheetName: product.sheet,
    widthMm: 0,
    heightMm: 0,
    billedHeightCm: null,
    billedWidthCm: null,
    quantity: 1,
    unitPrice: variant.priceHt,
    includePose: false,
    remise: 0,
    netAdjustmentMode: 'margin',
    netMarginWanted: 0,
    netDiscountWanted: 0,
    customDescription: variant.designation,
    customDescriptionManual: false,
    customImage: variant.imageSrc,
    hasDimensions: false,
    dimensionLabel: 'Accessoire',
    repere: '',
    showThermalData: false,
    leadTitle: 'Pilotage des volets depuis le smartphone',
    leadNotes: wantedId ? [] : ['Marque de la box à confirmer selon les moteurs'],
  };
};

/* ------------------------------------------------------------------------- */
/* Demande complète                                                          */
/* ------------------------------------------------------------------------- */

/** La pose est demandée sauf « Fourniture seule ». */
export const leadIncludesPose = (project) => !/seule/i.test(String(project?.pose || ''));

/**
 * Les lignes de panier d'une demande du site, dans l'ordre de la demande, la
 * box domotique (une seule) en dernier.
 * @param {object} project  `project_json` relayé par le script Google
 * @param {{now?: number}} [options]  horodatage des identifiants de ligne
 * @returns {object[]}
 */
export function buildLeadCartItems(project, { now = Date.now(), leadId = '' } = {}) {
  const lines = Array.isArray(project?.items) ? project.items : [];
  const includePose = leadIncludesPose(project);
  let sequence = 0;
  const nextId = () => `lead-${now}-${(sequence += 1)}`;
  const normalizedLeadId = String(leadId || project?.leadId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);

  const cartItems = [];
  // Manœuvres des volets pour lesquels le client demande la box (null = inconnue).
  const boxManoeuvres = [];
  for (const line of lines) {
    if (!line || typeof line !== 'object') continue;
    const ctx = { id: nextId(), includePose };
    const productId = String(line.productId || '');
    let item;
    if (productId === 'velux-configurateur') item = buildVeluxItem(line, ctx);
    else if (productId === 'custom-product' || line.horsCatalogue) item = buildCustomItem(line, ctx);
    else if (SPARE_PART_PRODUCT_IDS.has(productId) || /^piece-/.test(productId)) {
      item = buildCustomItem(line, ctx, ['Pièce détachée : référence et prix à choisir dans « Pièces détachées »']);
    } else item = buildCatalogItem(line, ctx);
    // Les photos de la ligne, par identifiant de dépôt (site : photos.js),
    // quand le script Google les a relayées ; sinon attachLeadPhotos() les
    // retrouve toutes par le leadId.
    const photoIds = (Array.isArray(line.photos) ? line.photos : [])
      .map((photo) => String(photo?.uploadId || '').trim())
      .filter((id) => /^lp_[a-f0-9]{32}$/.test(id));
    const declared = toInt(line.photoCount);
    if (declared > photoIds.length && photoIds.length > 0) {
      item.leadNotes = [...item.leadNotes, `${declared - photoIds.length} photo(s) non transmise(s) par le site`];
    }
    item.leadId = normalizedLeadId || null;
    item.leadPhotos = photoIds;
    cartItems.push(item);

    // Volet roulant demandé avec la fenêtre : sa propre ligne, juste après.
    let voletItem = productId.startsWith('volet-') ? item : null;
    if (hasLinkedVolet(line) && !productId.startsWith('volet-')) {
      voletItem = { ...buildLinkedVoletItem(line, { id: nextId(), includePose }), leadId: normalizedLeadId || null, leadPhotos: [] };
      cartItems.push(voletItem);
    }

    if ((Array.isArray(line.extraLines) ? line.extraLines : []).includes(BOX_DOMOTIQUE_PRODUCT_ID)) {
      const manoeuvre = line.voletLie?.manoeuvre || VOLET_PRODUCT_MANOEUVRE[productId] || null;
      boxManoeuvres.push(manoeuvre);
      if (manoeuvre === 'RADIO' && voletItem) voletItem.leadNotes = [...(voletItem.leadNotes || []), RADIO_BOX_NOTE];
    }
  }
  // Une seule box : GAPOSA dès qu'un volet solaire la demande ; aucune si
  // seuls des volets radio la demandent ; sinon (manœuvre inconnue, filaire…)
  // box par défaut, marque à confirmer.
  const boxManoeuvre = boxManoeuvres.includes('SOLAIRE')
    ? 'SOLAIRE'
    : boxManoeuvres.find((manoeuvre) => manoeuvre !== 'RADIO');
  if (boxManoeuvre !== undefined) {
    const box = buildBoxItem({ id: nextId() }, boxManoeuvre);
    if (box) cartItems.push({ ...box, leadId: normalizedLeadId || null, leadPhotos: [] });
  }
  return cartItems;
}

/**
 * Rapproche les photos reçues dans Storage (lib/lead-photo-service.js) des
 * lignes : celles dont la ligne est connue restent sur leur ligne ; s'il n'y
 * a aucune correspondance (script Google sans `photos`, ou photos envoyées
 * après coup), la première ligne de la demande les montre toutes.
 * @param {object[]} cartItems  lignes de buildLeadCartItems, modifiées en place
 * @param {Array<{uploadId: string}>} storedPhotos
 * @returns {{known: number, orphans: number}}
 */
export function attachLeadPhotos(cartItems, storedPhotos) {
  const stored = new Set((storedPhotos || []).map((photo) => photo.uploadId));
  let known = 0;
  for (const item of cartItems) {
    item.leadPhotos = (item.leadPhotos || []).filter((id) => stored.has(id));
    known += item.leadPhotos.length;
    delete item.leadShowAllPhotos;
  }
  const orphans = stored.size - known;
  if (orphans > 0 && cartItems.length) {
    const first = cartItems.find((item) => item.leadId) || cartItems[0];
    first.leadShowAllPhotos = true;
    if (known === 0) first.leadNotes = [...(first.leadNotes || []), `${stored.size} photo(s) de la demande, toutes menuiseries confondues`];
  }
  return { known, orphans };
}

/** Nombre de photos annoncées par la demande (elles restent à récupérer, lot suivant). */
export const leadPhotoCount = (project) =>
  (Array.isArray(project?.items) ? project.items : []).reduce(
    (sum, line) => sum + (toInt(line?.photoCount) || 0),
    0
  );

/** « Site · Marie Martin » : la demande du site se repère dans la liste des devis. */
export const buildLeadQuoteTitle = (clientData) => {
  const fullName = getClientFullName(clientData);
  return `Site · ${fullName || 'Demande sans nom'}`;
};
